import json
from pathlib import Path
import subprocess
import sys
import tempfile
import textwrap
import unittest


ROOT = Path(__file__).resolve().parents[1]
PARSER = ROOT / "fortran_to_workflow.py"


class ParserTests(unittest.TestCase):
    def parse(self, sources, *options):
        with tempfile.TemporaryDirectory() as directory:
            project = Path(directory)
            for name, source in sources.items():
                content = source if name.endswith(".f") else textwrap.dedent(source)
                (project / name).write_text(content.strip("\n") + "\n",
                                           encoding="utf-8")
            output = project / "graph.json"
            subprocess.run(
                [sys.executable, str(PARSER), ".", "-o", str(output), *options],
                cwd=project, check=True, capture_output=True, text=True,
            )
            return json.loads(output.read_text(encoding="utf-8"))

    def test_scoped_ids_survive_an_unrelated_declaration(self):
        source = """
            module alpha
            contains
              subroutine step()
              end subroutine
            end module
            module beta
            contains
              subroutine step()
              end subroutine
            end module
        """
        original = self.parse({"solver.f90": source})
        changed = self.parse({"earlier.f90": "module earlier\nend module", "solver.f90": source})
        steps = lambda graph: {n["parentName"]: n["id"] for n in graph["nodes"] if n["title"] == "step"}
        self.assertEqual(set(steps(original)), {"alpha", "beta"})
        self.assertEqual(steps(original), steps(changed))

    def test_use_only_resolves_aliases_and_data_in_the_declaring_module(self):
        graph = self.parse({"project.f90": """
            module alpha
              integer :: n = 1
            contains
              subroutine step()
              end subroutine
            end module
            module beta
            contains
              subroutine step()
              end subroutine
              subroutine n()
              end subroutine
            end module
            program main
              use alpha, only: advance => step, n
              call advance()
            end program
        """})
        nodes = {n["id"]: n for n in graph["nodes"]}
        outgoing = {e["kind"]: [] for e in graph["edges"]}
        for edge in graph["edges"]:
            if nodes[edge["source"]]["title"] == "main":
                outgoing[edge["kind"]].append(nodes[edge["target"]])
        self.assertEqual([n["title"] for n in outgoing["uses_module"]], ["alpha"])
        self.assertEqual({(n["title"], n["parentName"]) for n in outgoing["imports_symbol"]},
                         {("step", "alpha"), ("n", "alpha")})
        self.assertEqual([(n["title"], n["parentName"]) for n in outgoing["calls"]],
                         [("step", "alpha")])
        self.assertFalse(any(edge["label"] == "in" for edge in graph["edges"]))

    def test_intrinsic_qualifier_and_rename_without_only(self):
        graph = self.parse({"module.f90": """
            module iso_fortran_env
            contains
              subroutine step()
              end subroutine
            end module
            program main
              use, non_intrinsic :: iso_fortran_env, advance => step
              real :: x
              call advance()
              call random_number(x)
            end program
        """})
        nodes = {n["id"]: n["title"] for n in graph["nodes"]}
        self.assertEqual({(edge["kind"], nodes[edge["target"]])
                          for edge in graph["edges"] if nodes[edge["source"]] == "main"},
                         {("uses_module", "iso_fortran_env"), ("imports_symbol", "step"),
                          ("calls", "step")})

    def test_calls_ignore_literals_and_merge_case_variants(self):
        graph = self.parse({"calls.f90": """
            program main
              print *, "call fake()"
              call do_&
              &work()
              if (.true.) call DO_WORK()
            contains
              subroutine do_work()
              end
            end
        """})
        nodes = {n["id"]: n for n in graph["nodes"]}
        calls = [e for e in graph["edges"] if e["kind"] == "calls"]
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0]["sites"], [{"file": "calls.f90", "line": 3},
                                            {"file": "calls.f90", "line": 5}])
        self.assertEqual(nodes[calls[0]["target"]]["parentName"], "main")

    def test_implicit_main_and_interface_declaration(self):
        graph = self.parse({
            "legacy.f": "      CALL WORK\n      END\n      SUBROUTINE WORK\n      END",
            "other.f90": """
                program other
                  interface
                    subroutine declared()
                    end subroutine
                  end interface
                  call declared()
                end program
            """,
        })
        nodes = {n["id"]: n for n in graph["nodes"]}
        calls = {nodes[e["target"]]["title"]: e for e in graph["edges"] if e["kind"] == "calls"}
        self.assertEqual(nodes[calls["WORK"]["source"]]["kind"], "program")
        self.assertEqual(nodes[calls["declared"]["target"]]["type"], "external")

    def test_type_bound_call_preserves_the_member_expression(self):
        graph = self.parse({"binding.f90": """
            module types_mod
              type :: worker
              contains
                procedure :: work
              end type
            contains
              subroutine work(self)
                class(worker) :: self
              end subroutine
            end module
            program main
              use types_mod
              type(worker) :: workers(2)
              call workers(1)%work()
            end program
        """})
        nodes = {n["id"]: n for n in graph["nodes"]}
        calls = [e for e in graph["edges"] if e["kind"] == "calls"]
        self.assertEqual(len(calls), 1)
        self.assertEqual(nodes[calls[0]["target"]]["title"], "workers(1)%work")
        self.assertEqual(nodes[calls[0]["target"]]["kind"], "external_binding")

    def test_legacy_function_inference_honors_external_and_dummy_declarations(self):
        source = "\n".join("      " + statement for statement in (
            "SUBROUTINE DRIVER(SELECT, ITEMS)",
            "INTEGER N",
            "PARAMETER (N=2)",
            "DOUBLE PRECISION ITEMS(N), SCORE, VALUE",
            "LOGICAL SELECT",
            "EXTERNAL SELECT, SCORE",
            "IF (SELECT(ITEMS(1))) CALL REPORT(SCORE(ITEMS))",
            "VALUE = DABS(ITEMS(1))",
            "END",
            "DOUBLE PRECISION FUNCTION SCORE(A)",
            "DOUBLE PRECISION A(2)",
            "SCORE = SUM(A)",
            "END",
            "LOGICAL FUNCTION SELECT(X)",
            "DOUBLE PRECISION X",
            "SELECT = X .GT. 0",
            "END",
            "SUBROUTINE REPORT(VALUE)",
            "DOUBLE PRECISION VALUE",
            "END",
        ))
        graph = self.parse({"example.f": source}, "--infer-functions")
        inferred = [edge for edge in graph["edges"] if edge["kind"] == "inferred_call"]
        self.assertEqual({(edge["source"], edge["target"]) for edge in inferred}, {
            ("subroutine:driver", "function:score"),
            ("subroutine:driver", "subroutine:driver/external_procedure_argument:select"),
        })
        self.assertEqual([edge["sites"] for edge in inferred], [[{"file": "example.f", "line": 7}]] * 2)

    def test_typed_external_attributes_resolve_with_known_external_functions(self):
        graph = self.parse({"modules.f90": """
            program main
              real, external :: estimate
              print *, estimate(1.0)
            end program
            real function estimate(x)
              real :: x
              estimate = x
            end function
        """}, "--infer-functions")
        self.assertTrue(any(edge["target"] == "function:estimate" and edge["kind"] == "inferred_call"
                            for edge in graph["edges"]))

    def test_definition_sites_cover_a_symbol_defined_in_two_files(self):
        graph = self.parse({"a.f90": "subroutine shared()\nend subroutine",
                            "b.f90": "subroutine shared()\nend subroutine"})
        self.assertEqual(len(graph["nodes"]), 1)
        self.assertEqual(graph["nodes"][0]["definitionSites"],
                         [{"file": "a.f90", "line": 1}, {"file": "b.f90", "line": 1}])
        self.assertEqual(graph["diagnostics"][0]["code"], "duplicate_definition")

    def test_default_large_graph_layout_is_balanced(self):
        source = "\n".join(f"subroutine step_{i}()\nend subroutine" for i in range(400))
        graph = self.parse({"project.f90": source})
        positions = [(node["position"]["x"], node["position"]["y"]) for node in graph["nodes"]]
        self.assertEqual(len(set(positions)), 400)
        width = max(x for x, _ in positions) - min(x for x, _ in positions)
        height = max(y for _, y in positions) - min(y for _, y in positions)
        self.assertGreater(width, height * 0.75)

    def test_compiler_line_markers_preserve_original_source_locations(self):
        graph = self.parse({"expanded.f90": """
            # 0 "<built-in>"
            # 75 "src/original.F90" 1
            subroutine driver()
            #line 120 "includes/body.inc"
              call worker()
            # 80 "src/original.F90" 2
            end subroutine
            subroutine worker()
            end subroutine
        """})
        self.assertEqual(graph["diagnostics"], [])
        self.assertEqual(graph["nodes"][0]["site"], {"file": "src/original.F90", "line": 75})
        self.assertEqual(graph["nodes"][1]["site"], {"file": "src/original.F90", "line": 81})
        self.assertEqual(graph["edges"][0]["sites"], [{"file": "includes/body.inc", "line": 120}])

    def test_submodules_link_procedure_bodies_to_inherited_declarations(self):
        graph = self.parse({
            "a_body.f90": """
                submodule(engine:front) back
                  contains
                  module procedure outcome
                    value = 42
                  end procedure outcome
                end submodule
                submodule(engine) front
                  contains
                  module subroutine step()
                    call helper()
                  end subroutine
                end submodule front
            """,
            "z_interface.f90": """
                module engine
                  interface execute
                    module subroutine step()
                    end subroutine
                  end interface
                  interface
                    module function outcome() result(value)
                      integer :: value
                    end function
                  end interface
                contains
                  subroutine helper()
                  end subroutine
                end module
                program main
                  use engine, only: execute, outcome
                  call execute()
                  print *, outcome()
                end program
            """,
        }, "--infer-functions")
        nodes = {node["id"]: node for node in graph["nodes"]}
        front, back = "submodule:engine:front", "submodule:engine:back"
        step, outcome = f"{front}/module_procedure:step", f"{back}/module_procedure:outcome"
        self.assertEqual(nodes[front]["parentId"], "module:engine")
        self.assertEqual(nodes[back]["parentId"], front)
        self.assertEqual(nodes[outcome]["kind"], "function")
        self.assertEqual(nodes[outcome]["declarationSites"], [{"file": "z_interface.f90", "line": 7}])
        relations = {(edge["source"], edge["target"], edge["kind"]) for edge in graph["edges"]}
        self.assertTrue({
            (front, "module:engine", "submodule_of"),
            (back, front, "submodule_of"),
            ("module:engine/generic:execute", step, "generic_specific"),
            (step, "module:engine/subroutine:helper", "calls"),
            ("program:main", "module:engine/generic:execute", "calls"),
            ("program:main", outcome, "inferred_call"),
        } <= relations)
        self.assertEqual(graph["diagnostics"], [])

    def test_missing_ancestor_keeps_submodule_body_and_diagnoses_the_link(self):
        graph = self.parse({"body.f90": """
            submodule(absent:parent) child
            contains
              module subroutine run()
              end subroutine
            end submodule
        """})
        nodes = {node["id"]: node for node in graph["nodes"]}
        self.assertEqual(nodes["submodule:absent:child"]["parentId"], "external_submodule:absent:parent")
        self.assertIn("submodule:absent:child/module_procedure:run", nodes)
        self.assertIn("missing_submodule_parent", {notice["code"] for notice in graph["diagnostics"]})

    def test_generic_specific_does_not_replace_a_same_named_overload(self):
        graph = self.parse({"same_name.f90": """
            module arithmetic
              interface score
                module procedure :: score, score_int
              end interface
            contains
              real function score(x)
                real :: x
                score = x
              end function
              integer function score_int(x)
                integer :: x
                score_int = x
              end function
            end module
        """})
        edges = [edge for edge in graph["edges"] if edge["kind"] == "generic_specific"]
        self.assertEqual({edge["target"] for edge in edges},
                         {"module:arithmetic/function:score", "module:arithmetic/function:score_int"})

    def test_defined_io_interfaces_keep_following_procedures_in_the_module(self):
        graph = self.parse({"printable.f90": """
            module printable
              type thing
              end type
              interface write(formatted)
                module procedure :: output
              end interface
            contains
              subroutine output(dtv, unit, iotype, v_list, iostat, iomsg)
                type(thing), intent(in) :: dtv
                integer, intent(in) :: unit, v_list(:)
                character(*), intent(in) :: iotype
                integer, intent(out) :: iostat
                character(*), intent(inout) :: iomsg
                iostat = 0
              end subroutine
              subroutine later()
              end subroutine
            end module
        """})
        self.assertIn("module:printable/subroutine:later", {node["id"] for node in graph["nodes"]})
        self.assertIn("module:printable/generic:write(formatted)",
                      {edge["source"] for edge in graph["edges"] if edge["kind"] == "generic_specific"})
        self.assertEqual(graph["diagnostics"], [])

    def test_intrinsic_symbols_are_resolved_through_a_public_reexport(self):
        graph = self.parse({"kinds.f90": """
            module kinds
              use iso_fortran_env, only: index_kind => int64
              private
              public :: index_kind
            end module
            program main
              use kinds, only: index_kind
              integer(index_kind) :: value
              value = 1
            end program
        """})
        self.assertNotIn("iso_fortran_env", {node["title"] for node in graph["nodes"]})
        self.assertTrue(any(edge["target"] == "module:kinds/intrinsic_symbol:index_kind"
                            and edge["kind"] == "imports_symbol" for edge in graph["edges"]))
        self.assertEqual(graph["diagnostics"], [])

    def test_module_can_export_an_abstract_interface(self):
        graph = self.parse({"callbacks.f90": """
            module callbacks
              abstract interface
                integer function signature(input)
                  integer, intent(in) :: input
                end function
              end interface
            end module
            module client
              use callbacks, only: signature
              procedure(signature), pointer :: transform
            end module
        """}, "--infer-functions")
        target = "module:callbacks/abstract_interface:signature"
        self.assertIn(target, {node["id"] for node in graph["nodes"]})
        self.assertTrue(any(edge["kind"] == "imports_symbol" and edge["target"] == target
                            for edge in graph["edges"]))
        self.assertEqual(graph["diagnostics"], [])

    def test_partial_source_reports_directives_and_includes(self):
        graph = self.parse({"project.F90": """
            program main
            #ifdef FEATURE
              call fast()
            #endif
              include 'more.inc'
            end
        """}, "--project-id", "example")
        self.assertEqual(graph["projectId"], "example")
        self.assertEqual({note["code"] for note in graph["diagnostics"]},
                         {"preprocessing", "include", "unresolved_call"})


if __name__ == "__main__":
    unittest.main()
