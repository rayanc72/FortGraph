# FortGraph parser reference

The CLI turns Fortran source files into v3 graph JSON. It uses Python 3.10 or
later and the standard library. The viewer reads v2 and v3 graph files.
Select **Scan Project** in FortGraph to run the same parser in your browser.
Project Scanner also exposes the options for inferred calls and intrinsic
modules. [Scanner guide](../html_feature_list.md#project-scanner)

```text
python3 fortran_to_workflow.py INPUT [INPUT ...] [OPTIONS]
```

## Choose a source set

Give the parser one file, a list of files, or a directory. Use `-r` to
include subdirectories.

```bash
python3 fortran_to_workflow.py solver.f90 -o solver.json
python3 fortran_to_workflow.py constants.f90 solver.f90 main.f90 -o project.json
python3 fortran_to_workflow.py src -r --project-root . --project-id solver -o solver.json
```

For a project with multiple build configurations, use the files selected by one
build. Generate the Fortran from templates such as Fypp before scanning, and
apply the build's preprocessing flags and include paths. Keep compiler line
markers so the viewer can show original source locations, and keep the
appropriate fixed-form or free-form extension on the generated inputs.

| Source form | Extensions |
|---|---|
| Fixed form | `.f`, `.for`, `.ftn`, `.f77` |
| Free form | `.f90`, `.f95`, `.f03`, `.f08`, `.f18` |

Extensions are matched case-insensitively.

## Options

| Option | Effect |
|---|---|
| `-o`, `--output PATH` | Write the graph to `PATH`. Defaults to `fortran-deps.json`. |
| `-r`, `--recursive` | Include subdirectories of directory inputs. |
| `--project-root DIR` | Set the base for source paths. Defaults to the current directory. |
| `--project-id ID` | Identify scans of the same project in the viewer. Reuse the ID for refresh. |
| `--infer-functions` | Include possible calls to known functions, declared procedures, and imported symbols. |
| `--include-intrinsic-modules` | Include direct imports of intrinsic modules such as `iso_fortran_env` and `iso_c_binding`. |
| `--indent N` | Set the JSON indentation width. Defaults to 2. |

Direct calls are collected by default. Function inference is opt-in because an
expression of the form `name(...)` can also be an array reference or a type
constructor. Generic interfaces link to candidate specific procedures. Exact
overload selection and dynamic dispatch remain outside the analysis.

## Read the graph

Node IDs identify symbols by kind and declaring scope. Nodes and edges can
carry source locations. A separate module procedure can have a declaration
in one file and an implementation in another.

| Relationship | Meaning |
|---|---|
| `contains` | A scope defines a child symbol. |
| `submodule_of` | A submodule depends on its immediate parent. |
| `uses_module` | A scope imports a module. |
| `imports_symbol` | A scope imports a named symbol, optionally under a local alias. |
| `calls` | A scope issues a direct `CALL`. |
| `inferred_call` | A possible function call detected with `--infer-functions`. |
| `generic_specific` | A generic interface exposes a candidate specific procedure. |
| `link` | An untyped link preserved when importing older graphs. |

The graph carries analysis notices for unresolved references, raw
preprocessor directives, and unexpanded includes. In the viewer, open
**Inspect → Analysis notices** for the source locations.

[Graph JSON schema](../examples/basic/fortgraph.schema.json) · [Runnable sample](../examples/basic/README.md) · [Viewer guide](../html_feature_list.md)
