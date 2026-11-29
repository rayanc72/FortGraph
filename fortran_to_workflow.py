#!/usr/bin/env python3
"""
Convert Fortran source files into JSON understood by the FortGraph HTML.

The parser is intentionally dependency-free and targets common modern Fortran syntax.
It recognizes:

- modules
- subroutines
- functions
- programs
- module/procedure containment
- USE dependencies, including ONLY lists
- CALL dependencies
- simple function references when --infer-functions is enabled

Examples
--------
Parse one file:
    python fortran_to_workflow.py solver.f90 -o solver.json

Parse several files:
    python fortran_to_workflow.py src/*.f90 -o project.json

Parse a source tree:
    python fortran_to_workflow.py src --recursive -o project.json

Include likely function-call references:
    python fortran_to_workflow.py src -r --infer-functions -o project.json
"""

### --rayan; June 2026

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import re
import sys
from collections import defaultdict
from tempfile import NamedTemporaryFile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Iterable, Sequence


FORTRAN_SUFFIXES = {
    ".f", ".for", ".ftn", ".f77",
    ".f90", ".f95", ".f03", ".f08", ".f18",
}

INTRINSIC_MODULES = {
    "iso_c_binding",
    "iso_fortran_env",
    "ieee_arithmetic",
    "ieee_exceptions",
    "ieee_features",
    "omp_lib",
    "omp_lib_kinds",
    "openacc",
}

INTRINSIC_PROCEDURES = {
    "abs", "achar", "acos", "acosh", "adjustl", "adjustr", "aimag", "aint",
    "all", "allocated", "anint", "any", "asin", "asinh", "associated", "atan",
    "atan2", "atanh", "atomic_add", "atomic_and", "atomic_cas", "atomic_define",
    "atomic_fetch_add", "atomic_fetch_and", "atomic_fetch_or", "atomic_fetch_xor",
    "atomic_or", "atomic_ref", "atomic_xor", "bessel_j0", "bessel_j1", "bessel_jn",
    "bessel_y0", "bessel_y1", "bessel_yn", "bge", "bgt", "bit_size", "ble", "blt",
    "btest", "c_f_pointer", "c_f_procpointer", "ceiling", "char", "cmplx", "command_argument_count", "conjg",
    "cos", "cosh", "count", "cpu_time", "cshift", "date_and_time", "dble",
    "digits", "dim", "dot_product", "dprod", "eoshift", "epsilon", "erf", "erfc",
    "erfc_scaled", "execute_command_line", "exp", "exponent", "extends_type_of",
    "findloc", "floor", "fraction", "gamma", "get_command", "get_command_argument",
    "get_environment_variable", "huge", "hypot", "iachar", "iall", "iand", "iany",
    "ibclr", "ibits", "ibset", "ichar", "ieor", "image_index", "index", "int",
    "ior", "iparity", "ishft", "ishftc", "is_iostat_end", "is_iostat_eor",
    "kind", "lbound", "leadz", "len", "len_trim", "lge", "lgt", "lle", "llt",
    "log", "log10", "log_gamma", "logical", "maskl", "maskr", "matmul", "max",
    "maxexponent", "maxloc", "maxval", "merge", "merge_bits", "min", "minexponent",
    "minloc", "minval", "mod", "modulo", "move_alloc", "mvbits", "nearest",
    "new_line", "nint", "norm2", "not", "null", "num_images", "pack", "parity",
    "popcnt", "poppar", "precision", "present", "product", "radix", "random_number",
    "random_seed", "range", "rank", "real", "repeat", "reshape", "rrspacing",
    "same_type_as", "scale", "scan", "selected_char_kind", "selected_int_kind",
    "selected_real_kind", "set_exponent", "shape", "shifta", "shiftl", "shiftr",
    "sign", "sin", "sinh", "size", "spacing", "spread", "sqrt", "storage_size",
    "sum", "system_clock", "tan", "tanh", "this_image", "tiny", "trailz",
    "transfer", "transpose", "trim", "ubound", "unpack", "verify",
}

KEYWORDS_THAT_LOOK_LIKE_CALLS = {
    "allocate", "associate", "block", "case", "class", "close", "critical",
    "deallocate", "do", "else", "elseif", "end", "entry", "error", "forall",
    "format", "if", "inquire", "interface", "open", "print", "read", "select",
    "stop", "sync", "then", "where", "write",
}

NAME = r"[a-z][a-z0-9_]*"
GENERIC_SPEC = rf"(?:{NAME}|(?:operator|assignment|read|write)\s*\([^()]+\))"
PROCEDURE_PREFIX = r"pure|elemental|recursive|non_recursive|impure|module"
TYPE_SPEC = (
    r"(?:integer|real|complex|logical|character|double\s+precision|type|class)"
    r"(?:\s*\((?:[^()]|\([^()]*\))*\)|\s*\*\s*\w+)?"
)

MODULE_RE = re.compile(rf"^module\s+({NAME})$", re.I)
SUBMODULE_RE = re.compile(rf"^submodule\s*\(\s*({NAME})(?:\s*:\s*({NAME}))?\s*\)\s*({NAME})$", re.I)
PROCEDURE_RE = re.compile(
    rf"^(?:(?:{PROCEDURE_PREFIX}|{TYPE_SPEC})\s+)*(subroutine|function)\s+({NAME})"
    rf"(?=\s*(?:\(|$|bind\b|result\b))",
    re.I,
)
PROGRAM_RE = re.compile(rf"^program\s+({NAME})$", re.I)
END_SCOPE_RE = re.compile(rf"^end(?:\s*(submodule|module|subroutine|function|procedure|program)(?:\s+({NAME}))?)?$", re.I)
INTERFACE_RE = re.compile(rf"^(?:(abstract)\s+)?interface\b(?:\s+({GENERIC_SPEC}))?$", re.I)
END_INTERFACE_RE = re.compile(r"^end\s*interface\b", re.I)
TYPE_DEF_RE = re.compile(rf"^type(?:(?:\s*,[^:]+)?\s*::\s*|\s+)({NAME})$", re.I)
END_TYPE_RE = re.compile(r"^end\s*type\b", re.I)
UNSUPPORTED_UNIT_RE = re.compile(r"^block\s*data\b", re.I)
END_UNSUPPORTED_UNIT_RE = re.compile(r"^end\s*block\s*data\b", re.I)
USE_RE = re.compile(
    rf"^use\b\s*(?:,\s*(intrinsic|non_intrinsic)\s*::\s*|::\s*)?"
    rf"({NAME})(?:\s*,\s*(.*))?$",
    re.I,
)
IMPORT_NAME_RE = re.compile(rf"^{GENERIC_SPEC}$", re.I)
ACCESS_RE = re.compile(r"^(public|private)\b(?:\s*::\s*|\s+)?(.*)$", re.I)
VARIABLE_RE = re.compile(rf"^{TYPE_SPEC}(?:\s*,(.*?)::\s*|\s*::\s*|\s+)(.+)$", re.I)
PROCEDURE_DECLARATION_RE = re.compile(
    rf"^(external|intrinsic)\b(?:\s*::\s*|\s+)({NAME}(?:\s*,\s*{NAME})*)$", re.I,
)
PROCEDURE_LIST_RE = re.compile(
    rf"^(module\s+)?procedure\b(?:\s*::\s*|\s+)({NAME}(?:\s*,\s*{NAME})*)$", re.I,
)
CALL_COMPONENT = rf"{NAME}(?:\s*\((?:[^()]|\([^()]*\))*\))?"
CALL_RE = re.compile(rf"(?:^|\)\s*)call\s+((?:{CALL_COMPONENT}\s*%\s*)*{NAME})\b", re.I)
IDENT_CALL_RE = re.compile(rf"\b({NAME})\s*\(", re.I)
LINE_MARKER_RE = re.compile(r'^\s*#\s*(?:line\s+)?(\d+)(?:\s+"((?:[^"\\]|\\.)*)")?(?:\s+\d+)*\s*$', re.I)


@dataclass(frozen=True, order=True)
class SourceLocation:
    file: str
    line: int

    def as_json(self) -> dict:
        return {"file": self.file, "line": self.line}


@dataclass
class Node:
    key: str
    title: str
    kind: str
    parent: str | None
    site: SourceLocation | None
    additional_sites: set[SourceLocation] = field(default_factory=set)
    declaration_sites: set[SourceLocation] = field(default_factory=set)

    @property
    def node_type(self) -> str:
        if self.kind in {"module", "submodule"}:
            return "module"
        if self.kind in {"program", "function", "subroutine", "module_procedure"}:
            return "subroutine"
        if self.kind.startswith("external_"):
            return "external"
        return "symbol"


@dataclass
class Edge:
    source: str
    target: str
    kind: str
    label: str
    sites: set[SourceLocation] = field(default_factory=set)


@dataclass(frozen=True)
class Use:
    source: str
    module: str
    nature: str
    only: bool
    imports: tuple[tuple[str, str], ...]
    site: SourceLocation


@dataclass(frozen=True)
class Call:
    source: str
    name: str
    kind: str
    site: SourceLocation


@dataclass(frozen=True)
class ModuleProcedure:
    name: str
    kind: str
    arguments: frozenset[str]
    site: SourceLocation


def normalized_name(name: str) -> str:
    return re.sub(r"\s+", "", name).casefold()


def scan_line(line: str, quote: str | None = None, *, mask: bool = False) -> tuple[str, str | None]:
    """Strip comments or mask literals, retaining spaces and doubled quote escapes."""
    result = []
    index = 0
    while index < len(line):
        char = line[index]
        if quote:
            result.append(" " if mask else char)
            if char == quote:
                if index + 1 < len(line) and line[index + 1] == quote:
                    result.append(" " if mask else char)
                    index += 1
                else:
                    quote = None
        elif char in {"'", '"'}:
            quote = char
            result.append(" " if mask else char)
        elif char == "!":
            break
        else:
            result.append(char)
        index += 1
    return "".join(result), quote


def split_parts(text: str, separator: str) -> Iterable[str]:
    masked, _ = scan_line(text, mask=True)
    depth, start = 0, 0
    for index, char in enumerate(masked):
        if char in "([":
            depth += 1
        elif char in ")]":
            depth -= 1
        elif char == separator and depth == 0:
            part = text[start:index].strip()
            if part:
                yield part
            start = index + 1
    if part := text[start:].strip():
        yield part


def source_lines(text: str, file: str, project_root: Path) -> Iterable[tuple[SourceLocation, str]]:
    number = 1
    for raw in text.splitlines():
        if marker := LINE_MARKER_RE.fullmatch(raw):
            number = int(marker[1])
            name = marker[2]
            if name and not (name.startswith("<") and name.endswith(">")):
                original = project_root / re.sub(r'\\(["\\])', r'\1', name)
                file = Path(os.path.relpath(original.resolve(), project_root)).as_posix()
            continue
        yield SourceLocation(file, max(1, number)), raw
        number += 1


def logical_statements(lines: Iterable[tuple[SourceLocation, str]], *,
                       fixed_form: bool) -> Iterable[tuple[SourceLocation, str]]:
    parts: list[str] = []
    start: SourceLocation
    quote = None
    for site, raw in lines:
        stripped = raw.lstrip()
        if not stripped or stripped.startswith(("!", "#")):
            continue

        if fixed_form:
            raw = raw.expandtabs(8)
            if raw[0] in "cC*" or not raw[6:72].strip():
                continue
            continuing = raw[5] not in " 0"
            body = raw[6:72]
            if not continuing and parts:
                yield from ((start, statement) for statement in split_parts("".join(parts), ";"))
                parts, quote = [], None
        else:
            continuing = stripped.startswith("&")
            body = stripped[1:] if continuing else stripped

        previous_quote = quote
        clean, quote = scan_line(body, quote)
        if not parts:
            start = site
        elif (fixed_form and not previous_quote) or (not fixed_form and not continuing):
            parts.append(" ")

        tail = clean.rstrip()
        if not fixed_form and tail.endswith("&"):
            parts.append(tail[:-1])
            continue

        parts.append(clean)
        if not fixed_form:
            yield from ((start, statement) for statement in split_parts("".join(parts), ";"))
            parts, quote = [], None

    if parts:
        yield from ((start, statement) for statement in split_parts("".join(parts), ";"))


def parse_use(match: re.Match[str], source: str, site: SourceLocation) -> Use | None:
    nature, module, clause = match.groups()
    clause = clause or ""
    only = re.match(r"only\s*:\s*", clause, re.I)
    if only:
        clause = clause[only.end():]
    imports = []
    for item in split_parts(clause, ","):
        alias, delimiter, remote = item.partition("=>")
        alias = alias.strip()
        remote = remote.strip() if delimiter else alias
        if not (IMPORT_NAME_RE.fullmatch(alias) and IMPORT_NAME_RE.fullmatch(remote)):
            return None
        if not only and not delimiter:
            return None
        imports.append((alias, remote))
    return Use(source, module, (nature or "").casefold(), bool(only), tuple(imports), site)


def declaration_names(declarators: str) -> Iterable[str]:
    for item in split_parts(declarators, ","):
        name = re.match(NAME + r"(?=\s*(?:[=(\[*]|$))", item, re.I)
        if name:
            yield name[0]


def procedure_arguments(statement: str, end_of_name: int) -> frozenset[str]:
    match = re.match(r"\s*\(([^()]*)\)", statement[end_of_name:])
    return frozenset(normalized_name(argument) for argument in split_parts(match[1], ",")) if match else frozenset()


def has_module_prefix(statement: str, kind_start: int) -> bool:
    prefix = re.sub(r"\([^)]*\)", "", statement[:kind_start])
    return bool(re.search(r"\bmodule\b", prefix, re.I))


class GraphBuilder:
    def __init__(
        self,
        *,
        include_intrinsic_modules: bool = False,
        infer_functions: bool = False,
        project_root: Path | None = None,
        project_id: str | None = None,
    ) -> None:
        self.include_intrinsic_modules = include_intrinsic_modules
        self.infer_functions = infer_functions
        self.project_root = (project_root or Path.cwd()).resolve()
        self.project_id = project_id
        self.nodes: dict[str, Node] = {}
        self.edges: dict[tuple[str, str, str, str], Edge] = {}
        self.definitions: dict[str | None, dict[str, str]] = defaultdict(dict)
        self.generics: dict[str, dict[str, str]] = defaultdict(dict)
        self.generic_members: list[tuple[str, str, SourceLocation, bool]] = []
        self.connected_generics: set[str] = set()
        self.submodules: dict[str, tuple[str, str | None]] = {}
        self.module_declarations: dict[str, dict[str, ModuleProcedure]] = defaultdict(dict)
        self.module_implementations: list[str] = []
        self.separate_bodies: set[str] = set()
        self.local_variables: dict[str, set[str]] = defaultdict(set)
        self.dummy_arguments: dict[str, set[str]] = defaultdict(set)
        self.procedure_attributes: dict[str, dict[str, str]] = defaultdict(dict)
        self.module_access: dict[str, dict[str, bool]] = defaultdict(dict)
        self.modules: dict[str, str] = {}
        self.pending_uses: list[Use] = []
        self.pending_calls: list[Call] = []
        self.uses: dict[str, list[tuple[Use, str]]] = defaultdict(list)
        self.skipped_intrinsic_imports: dict[str, dict[str, tuple[str, SourceLocation]]] = defaultdict(dict)
        self.diagnostics: list[dict] = []

    def diagnose(self, code: str, message: str, site: SourceLocation) -> None:
        self.diagnostics.append({"code": code, "message": message, **site.as_json()})

    def add_node(self, kind: str, name: str, parent: str | None = None,
                 site: SourceLocation | None = None, *, identity: str | None = None,
                 key_kind: str | None = None) -> str:
        key = f"{parent + '/' if parent else ''}{key_kind or kind}:{identity or normalized_name(name)}"
        if existing := self.nodes.get(key):
            if site and site != existing.site and site not in existing.additional_sites:
                existing.additional_sites.add(site)
                self.diagnose("duplicate_definition", f"Another definition of {name}.", site)
            return key

        self.nodes[key] = Node(key, name, kind, parent, site)
        if site:
            if kind == "module":
                self.modules[normalized_name(name)] = key
            elif kind == "generic" and parent:
                self.generics[parent][normalized_name(name)] = key
            elif kind not in {"program", "submodule"}:
                self.definitions[parent][normalized_name(name)] = key
        if parent and site:
            self.add_edge(parent, key, "contains", "contains", site)
        return key

    def add_edge(self, source: str, target: str, kind: str, label: str,
                 site: SourceLocation | None = None, *, alias: str = "") -> None:
        key = (source, target, kind, normalized_name(alias))
        edge = self.edges.get(key)
        if edge is None:
            edge = self.edges[key] = Edge(source, target, kind, label)
        if site:
            edge.sites.add(site)

    def parse_files(self, files: Sequence[Path]) -> None:
        for path in files:
            self.parse_file(path)
        self.resolve_submodules()
        self.bind_module_procedures()
        self.resolve_references()

    def parse_file(self, path: Path) -> None:
        text = path.read_text(encoding="utf-8", errors="replace")
        file = Path(os.path.relpath(path.resolve(), self.project_root)).as_posix()
        if "�" in text:
            self.diagnose("encoding", "Source contains unreadable UTF-8 characters.", SourceLocation(file, 1))
        def active_lines():
            for site, raw in source_lines(text, file, self.project_root):
                if re.match(r"^\s*#\s*[a-z]", raw, re.I):
                    self.diagnose("preprocessing", "Preprocessor directive was not evaluated.", site)
                yield site, raw

        stack: list[str] = []
        interfaces: list[tuple[str | None, bool]] = []
        inside_type = False
        unsupported_unit = False
        for site, statement in logical_statements(active_lines(), fixed_form=is_fixed_form(path)):
            clean = re.sub(r"^\d+\s+", "", statement)
            if unsupported_unit:
                unsupported_unit = not bool(END_UNSUPPORTED_UNIT_RE.match(clean))
                continue
            if re.match(r"^include\b\s*['\"]", clean, re.I):
                self.diagnose("include", "Include file was not expanded.", site)
                continue

            parent = stack[-1] if stack else None
            if match := INTERFACE_RE.match(clean):
                generic = None
                if not interfaces and parent and match[2]:
                    generic = self.generics[parent].get(normalized_name(match[2]))
                    if not generic:
                        generic = self.add_node("generic", match[2], parent, site)
                interfaces.append((generic, bool(match[1])))
                continue
            if END_INTERFACE_RE.match(clean):
                if interfaces:
                    interfaces.pop()
                continue
            if interfaces:
                if len(interfaces) == 1 and parent:
                    generic, abstract = interfaces[0]
                    self.record_interface_member(parent, generic, clean, site, abstract=abstract)
                continue

            if END_TYPE_RE.match(clean):
                inside_type = False
                continue
            if inside_type:
                continue
            if match := TYPE_DEF_RE.fullmatch(clean):
                if parent and self.nodes[parent].kind in {"module", "submodule"}:
                    self.add_node("derived_type", match[1], parent, site)
                inside_type = True
                continue

            if match := END_SCOPE_RE.fullmatch(clean):
                if parent:
                    node = self.nodes[parent]
                    terminator = match[1].casefold() if match[1] else None
                    if (not terminator or terminator == node.kind
                            or (terminator == "procedure" and parent in self.separate_bodies)) and (
                        not match[2] or normalized_name(match[2]) == normalized_name(node.title)
                    ):
                        stack.pop()
                    else:
                        self.diagnose("scope", f"Unexpected scope terminator for {node.title}.", site)
                continue

            if match := SUBMODULE_RE.fullmatch(clean):
                ancestor, host, name = match.groups()
                key = self.add_node("submodule", name, site=site,
                                    identity=f"{normalized_name(ancestor)}:{normalized_name(name)}")
                self.submodules[key] = (ancestor, host)
                stack.append(key)
                continue
            if match := MODULE_RE.fullmatch(clean):
                stack.append(self.add_node("module", match[1], site=site))
                continue
            if match := PROGRAM_RE.fullmatch(clean):
                stack.append(self.add_node("program", match[1], site=site))
                continue
            if (parent and self.nodes[parent].kind in {"module", "submodule"}
                    and (match := PROCEDURE_LIST_RE.fullmatch(clean)) and match[1] and "," not in match[2]):
                procedure = self.add_node("module_procedure", match[2], parent, site)
                self.module_implementations.append(procedure)
                self.separate_bodies.add(procedure)
                stack.append(procedure)
                continue
            if match := PROCEDURE_RE.match(clean):
                kind, title = match.groups()
                separate = parent and has_module_prefix(clean, match.start(1))
                procedure = self.add_node(kind.casefold(), title, parent, site,
                                          key_kind="module_procedure" if separate else None)
                if separate:
                    self.module_implementations.append(procedure)
                self.dummy_arguments[procedure].update(procedure_arguments(clean, match.end()))
                stack.append(procedure)
                continue
            if UNSUPPORTED_UNIT_RE.match(clean):
                self.diagnose("unsupported_scope", "This program unit is outside the supported scope syntax.", site)
                unsupported_unit = True
                continue

            if parent is None:
                parent = self.add_node("program", f"{Path(site.file).stem} (main)", site=site,
                                       identity=f"implicit:{site.file}")
                stack.append(parent)

            if match := USE_RE.fullmatch(clean):
                if use := parse_use(match, parent, site):
                    self.pending_uses.append(use)
                else:
                    self.diagnose("unsupported_use", "Could not interpret the USE imports.", site)
                continue
            if re.match(r"^use(?:\s+|,|::)", clean, re.I) and "=" not in clean:
                self.diagnose("unsupported_use", "Could not interpret the USE statement.", site)
                continue

            if self.nodes[parent].kind == "module" and (match := ACCESS_RE.fullmatch(clean)):
                public = match[1].casefold() == "public"
                names = list(split_parts(match[2], ","))
                if not match[2] or all(IMPORT_NAME_RE.fullmatch(name) for name in names):
                    for name in names or [""]:
                        self.module_access[parent][normalized_name(name)] = public
                    continue

            if match := PROCEDURE_DECLARATION_RE.fullmatch(clean):
                for name in split_parts(match[2], ","):
                    self.procedure_attributes[parent][normalized_name(name)] = match[1].casefold()
                continue
            if match := VARIABLE_RE.match(clean):
                names = list(declaration_names(match[2]))
                if names:
                    attributes = {normalized_name(item) for item in split_parts(match[1] or "", ",")}
                    if attributes & {"external", "intrinsic"}:
                        attribute = "external" if "external" in attributes else "intrinsic"
                        self.procedure_attributes[parent].update(
                            (normalized_name(name), attribute) for name in names
                        )
                    elif self.nodes[parent].kind in {"module", "submodule"}:
                        for name in names:
                            self.add_node("variable", name, parent, site)
                            if attributes & {"public", "private"}:
                                self.module_access[parent][normalized_name(name)] = "public" in attributes
                    else:
                        self.local_variables[parent].update(map(normalized_name, names))
                    continue

            code, _ = scan_line(clean, mask=True)
            explicit = CALL_RE.search(code)
            if explicit:
                self.pending_calls.append(Call(parent, explicit[1], "calls", site))
            if self.infer_functions and not declaration_like(code):
                expression = code[:explicit.start()] + " " + code[explicit.end():] if explicit else code
                for candidate in IDENT_CALL_RE.finditer(expression):
                    name = candidate[1]
                    prefix = expression[:candidate.start()].strip()
                    keyword = normalized_name(name) in KEYWORDS_THAT_LOOK_LIKE_CALLS
                    if not prefix.endswith("%") and not (keyword and prefix.casefold() in {"", "else"}):
                        self.pending_calls.append(Call(parent, name, "inferred_call", site))

        for key in stack:
            node = self.nodes[key]
            if node.site:
                self.diagnose("scope", f"No matching END found for {node.title}.", node.site)

    def record_interface_member(self, owner: str, generic: str | None,
                                statement: str, site: SourceLocation, *, abstract: bool) -> None:
        if match := PROCEDURE_RE.match(statement):
            kind, name = match.groups()
            if abstract:
                self.add_node("abstract_interface", name, owner, site)
                return
            separate = has_module_prefix(statement, match.start(1))
            if separate:
                arguments = procedure_arguments(statement, match.end())
                self.module_declarations[owner][normalized_name(name)] = ModuleProcedure(
                    name, kind.casefold(), arguments, site,
                )
            if generic:
                self.generic_members.append((generic, name, site, not separate))
        elif generic and (match := PROCEDURE_LIST_RE.fullmatch(statement)):
            self.generic_members.extend((generic, name, site, False) for name in split_parts(match[2], ","))

    def resolve_submodules(self) -> None:
        parents: dict[str, str] = {}
        ancestors: dict[str, str] = {}
        for key, (ancestor, host) in self.submodules.items():
            site = self.nodes[key].site
            name = normalized_name(ancestor)
            root = self.modules.get(name)
            if not root:
                root = self.add_node("external_module", ancestor)
                if site:
                    self.diagnose("missing_submodule_parent", f"Ancestor module {ancestor} is outside the scan.", site)
            ancestors[key] = root
            parent = root
            if host:
                identity = f"{name}:{normalized_name(host)}"
                parent = f"submodule:{identity}"
                if parent not in self.submodules:
                    parent = self.add_node("external_submodule", host, identity=identity)
                    self.nodes[parent].parent = root
                    if site:
                        self.diagnose("missing_submodule_parent", f"Parent submodule {ancestor}:{host} is outside the scan.", site)
            parents[key] = parent

        for key, parent in parents.items():
            node = self.nodes[key]
            seen = {key}
            cursor = parent
            while cursor in parents and cursor not in seen:
                seen.add(cursor)
                cursor = parents[cursor]
            if cursor in seen:
                if node.site:
                    self.diagnose("submodule_cycle", f"Invalid parent cycle for {node.title}.", node.site)
                parent = ancestors[key]
            node.parent = parent
            self.add_edge(key, parent, "submodule_of", "submodule of", node.site)

    def host_scopes(self, scope: str | None) -> Iterable[str]:
        while scope:
            yield scope
            scope = self.nodes[scope].parent

    def bind_module_procedures(self) -> None:
        for key in self.module_implementations:
            body = self.nodes[key]
            name = normalized_name(body.title)
            for host in self.host_scopes(body.parent):
                declaration = self.module_declarations.get(host, {}).get(name)
                if declaration:
                    body.kind = declaration.kind
                    body.declaration_sites.add(declaration.site)
                    self.dummy_arguments[key].update(declaration.arguments)
                    self.definitions[host][name] = key
                    break

        for scope, declarations in self.module_declarations.items():
            for name, declaration in declarations.items():
                if name not in self.definitions[scope]:
                    key = self.add_node("external_module_procedure", declaration.name, scope)
                    self.definitions[scope][name] = key
                    self.diagnose("missing_module_procedure",
                                  f"Implementation of {declaration.name} is outside the scan.", declaration.site)
                self.nodes[self.definitions[scope][name]].declaration_sites.add(declaration.site)

    def bind_generic_members(self) -> None:
        for generic, title, site, declared_external in self.generic_members:
            name = normalized_name(title)
            if declared_external:
                target = self.definitions[None].get(name) or self.add_node("external_procedure", title)
                self.nodes[target].declaration_sites.add(site)
            else:
                target = None
                for host in self.host_scopes(self.nodes[generic].parent):
                    target = self.definitions.get(host, {}).get(name)
                    if not target:
                        imports = self.import_targets(host, name)
                        if len(imports) == 1:
                            target = next(iter(imports))
                    if target:
                        break
                if not target:
                    self.diagnose("unresolved_specific", f"Specific procedure {title} is outside the scan.", site)
                    continue
            self.add_edge(generic, target, "generic_specific", "specific procedure", site)
            self.connected_generics.add(generic)

    def module_targets(self, module: str, name: str, visited: frozenset[str]) -> set[str]:
        access = self.module_access.get(module, {})
        if module in visited or not access.get(name, access.get("", True)):
            return set()
        direct = self.generics.get(module, {}).get(name) or self.definitions.get(module, {}).get(name)
        if direct:
            return {direct}
        imported = self.skipped_intrinsic_imports.get(module, {}).get(name)
        if imported:
            local_name, site = imported
            return {self.add_node("intrinsic_symbol", local_name, module, site)}
        return self.import_targets(module, name, visited | {module})

    def import_targets(self, scope: str, name: str,
                       visited: frozenset[str] = frozenset()) -> set[str]:
        targets = set()
        for use, module in self.uses.get(scope, ()):
            names = {normalized_name(local): remote for local, remote in use.imports}
            if name in names:
                targets.update(self.explicit_targets(module, names[name], visited))
            elif not use.only and name not in {normalized_name(remote) for _, remote in use.imports}:
                targets.update(self.module_targets(module, name, visited))
        return targets

    def explicit_targets(self, module: str, remote: str, visited: frozenset[str]) -> set[str]:
        candidates = self.module_targets(module, normalized_name(remote), visited)
        if not candidates and self.nodes[module].kind == "external_module":
            return {self.add_node("external_symbol", remote, module)}
        return candidates

    def resolve_references(self) -> None:
        for use in self.pending_uses:
            name = normalized_name(use.module)
            defined = self.modules.get(name)
            intrinsic = use.nature == "intrinsic" or (
                not use.nature and not defined and name in INTRINSIC_MODULES
            )
            if intrinsic and not self.include_intrinsic_modules:
                self.skipped_intrinsic_imports[use.source].update(
                    (normalized_name(local), (local, use.site)) for local, _ in use.imports
                )
                continue
            module = (defined if not intrinsic else None) or self.add_node(
                "external_module", use.module, identity=f"intrinsic:{name}" if intrinsic else name,
            )
            self.uses[use.source].append((use, module))
            self.add_edge(use.source, module, "uses_module", "USE", use.site)

        for uses in self.uses.values():
            for use, module in uses:
                for local, remote in use.imports:
                    targets = self.explicit_targets(module, remote, frozenset({use.source}))
                    if len(targets) == 1:
                        target = next(iter(targets))
                    else:
                        target = self.add_node("external_symbol", remote, module)
                        self.diagnose("unresolved_import", f"Could not resolve {remote} in {use.module}.", use.site)
                    label = "ONLY: " if use.only else "IMPORT: "
                    label += remote if normalized_name(local) == normalized_name(remote) else f"{local} => {remote}"
                    self.add_edge(use.source, target, "imports_symbol", label, use.site, alias=local)

        self.bind_generic_members()
        for call in self.pending_calls:
            self.resolve_call(call)

    def resolve_call(self, call: Call) -> None:
        name = normalized_name(call.name)
        target = None
        ambiguous = False
        declared_external = False
        if "%" not in name:
            scope: str | None = call.source
            while scope:
                attribute = self.procedure_attributes.get(scope, {}).get(name)
                if attribute == "intrinsic":
                    return
                if attribute == "external":
                    declared_external = True
                    if name in self.dummy_arguments.get(scope, ()):
                        target = self.add_node("external_procedure_argument", call.name, scope)
                    else:
                        target = self.definitions[None].get(name)
                    break
                if name in self.local_variables.get(scope, ()) or name in self.dummy_arguments.get(scope, ()):
                    if call.kind == "inferred_call":
                        return
                    break
                direct = self.generics.get(scope, {}).get(name) or self.definitions.get(scope, {}).get(name)
                if direct:
                    target = direct
                    break
                candidates = self.import_targets(scope, name)
                if candidates:
                    if len(candidates) == 1:
                        target = next(iter(candidates))
                    else:
                        ambiguous = True
                    break
                if name in self.skipped_intrinsic_imports.get(scope, ()):
                    return
                scope = self.nodes[scope].parent
            else:
                target = self.definitions[None].get(name)
                if not target and name in INTRINSIC_PROCEDURES:
                    return

        if call.kind == "inferred_call":
            if target and self.nodes[target].kind in {"variable", "derived_type", "subroutine", "abstract_interface"}:
                return
            # A bare name followed by parentheses is also legal for arrays and other expressions.
            if not target and not declared_external and not ambiguous:
                return

        if target is None:
            if "%" in name:
                target = self.add_node("external_binding", name, call.source)
            elif ambiguous:
                target = self.add_node("external_ambiguous", call.name, call.source)
            else:
                target = self.add_node("external_procedure", call.name)
        if (self.nodes[target].kind.startswith("external_")
                or (self.nodes[target].kind == "generic" and target not in self.connected_generics)):
            self.diagnose("unresolved_call", f"Could not resolve the implementation of {call.name}.", call.site)
        prefix = "CALL" if call.kind == "calls" else "FUNC"
        self.add_edge(call.source, target, call.kind, f"{prefix} {call.name}", call.site)

    def as_json(self) -> dict:
        nodes = []
        type_counts: dict[str, int] = defaultdict(int)
        totals: dict[str, int] = defaultdict(int)
        for node in self.nodes.values():
            totals[node.node_type] += 1
        columns = max(10, math.ceil(math.sqrt(len(self.nodes) * 0.7)))
        first_row = {}
        next_row = 0
        for kind in ("module", "subroutine", "symbol", "external"):
            first_row[kind] = next_row
            next_row += max(1, (totals[kind] + columns - 1) // columns)
        for node in self.nodes.values():
            kind = node.node_type
            row = type_counts[kind]
            type_counts[kind] += 1
            nodes.append({
                "id": node.key,
                "type": kind,
                "kind": node.kind,
                "title": node.title,
                "parentId": node.parent,
                "parentName": self.nodes[node.parent].title if node.parent else None,
                "position": {"x": 120 + (row % columns) * 290,
                             "y": 120 + (first_row[kind] + row // columns) * 150},
                **({"site": node.site.as_json()} if node.site else {}),
                **({"definitionSites": [site.as_json() for site in sorted({node.site} | node.additional_sites)]}
                   if node.site and node.additional_sites else {}),
                **({"declarationSites": [site.as_json() for site in sorted(node.declaration_sites)]}
                   if node.declaration_sites else {}),
                **({"nature": "intrinsic"} if node.key.startswith("external_module:intrinsic:") else {}),
            })
        edges = []
        for key, edge in sorted(self.edges.items()):
            digest = hashlib.sha256(json.dumps(key).encode()).hexdigest()[:24]
            edges.append({
                "id": f"edge:{digest}",
                "source": edge.source,
                "target": edge.target,
                "label": edge.label,
                "kind": edge.kind,
                "type": "contains" if edge.kind == "contains" else "use",
                "sites": [site.as_json() for site in sorted(edge.sites)],
            })
        return {
            "version": 3,
            **({"projectId": self.project_id} if self.project_id else {}),
            "nodes": nodes,
            "edges": edges,
            "diagnostics": self.diagnostics,
        }


def declaration_like(statement: str) -> bool:
    return bool(re.match(
        rf"^\s*(?:{TYPE_SPEC}|procedure|external|intrinsic|dimension|parameter|"
        r"public|private|interface|use|implicit)\b(?!\s*\()",
        statement, re.I,
    )) or "::" in statement


def is_fixed_form(path: Path) -> bool:
    return path.suffix.casefold() in {".f", ".for", ".ftn", ".f77"}


def collect_files(inputs: Sequence[Path], recursive: bool) -> list[Path]:
    files: list[Path] = []
    seen: set[Path] = set()

    for item in inputs:
        if not item.exists():
            raise FileNotFoundError(f"Input does not exist: {item}")

        candidates: Iterable[Path]
        if item.is_dir():
            pattern = "**/*" if recursive else "*"
            candidates = item.glob(pattern)
        else:
            candidates = [item]

        for path in candidates:
            if (
                path.is_file()
                and path.suffix.casefold() in FORTRAN_SUFFIXES
                and path.resolve() not in seen
            ):
                files.append(path)
                seen.add(path.resolve())

    return sorted(files, key=lambda path: (str(path).casefold(), str(path)))


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description=(
            "Parse Fortran source and generate JSON for the "
            "Fortran Dependency Tracker HTML."
        )
    )
    parser.add_argument(
        "inputs",
        nargs="+",
        type=Path,
        help="Fortran source file(s) or source directories.",
    )
    parser.add_argument(
        "-o",
        "--output",
        type=Path,
        default=Path("fortran-deps.json"),
        help="Output JSON path (default: fortran-deps.json).",
    )
    parser.add_argument(
        "-r",
        "--recursive",
        action="store_true",
        help="Recursively scan input directories.",
    )
    parser.add_argument(
        "--include-intrinsic-modules",
        action="store_true",
        help="Include ISO/IEEE/OpenMP intrinsic modules as external nodes.",
    )
    parser.add_argument(
        "--infer-functions",
        action="store_true",
        help=(
            "Infer function calls to known functions, declared procedures, and imported symbols."
        ),
    )
    parser.add_argument(
        "--project-root", type=Path, default=Path.cwd(),
        help="Base directory for source paths in the output (default: current directory).",
    )
    parser.add_argument(
        "--project-id",
        help="Stable name used by the viewer to identify this project's imports.",
    )
    parser.add_argument(
        "--indent",
        type=int,
        default=2,
        help="JSON indentation width (default: 2).",
    )
    return parser


def main() -> int:
    args = build_parser().parse_args()

    try:
        files = collect_files(args.inputs, args.recursive)
    except FileNotFoundError as error:
        print(f"error: {error}", file=sys.stderr)
        return 2

    if not files:
        print("error: no Fortran source files found", file=sys.stderr)
        return 2

    if args.output.resolve() in {path.resolve() for path in files}:
        print("error: output path is also a source file", file=sys.stderr)
        return 2

    graph = GraphBuilder(
        include_intrinsic_modules=args.include_intrinsic_modules,
        infer_functions=args.infer_functions,
        project_root=args.project_root,
        project_id=args.project_id,
    )

    temporary = None
    try:
        graph.parse_files(files)
        args.output.parent.mkdir(parents=True, exist_ok=True)
        with NamedTemporaryFile(mode="w", encoding="utf-8", dir=args.output.parent,
                                delete=False) as output:
            temporary = Path(output.name)
            json.dump(graph.as_json(), output, indent=args.indent)
            output.write("\n")
        temporary.replace(args.output)
    except OSError as error:
        print(f"error: {error}", file=sys.stderr)
        return 2
    finally:
        if temporary:
            temporary.unlink(missing_ok=True)

    if graph.diagnostics:
        print(f"{len(graph.diagnostics)} analysis notice(s) included in the JSON.", file=sys.stderr)
    print(
        f"Wrote {args.output} "
        f"({len(graph.nodes)} nodes, {len(graph.edges)} edges, "
        f"{len(files)} source file{'s' if len(files) != 1 else ''})."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
