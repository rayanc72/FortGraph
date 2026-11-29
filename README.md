# FortGraph

FortGraph turns Fortran source into an interactive dependency graph. Follow a
routine to its callers, trace a module into its submodules, and inspect the
source locations behind a dependency.

[Open FortGraph](https://rayanc72.github.io/FortGraph/FortGraph.html) · [Download v1.0.0](https://github.com/rayanc72/FortGraph/releases/tag/v1.0.0) · [Sample graph](https://raw.githubusercontent.com/rayanc72/FortGraph/main/examples/basic/sample_project.json) · [Viewer guide](html_feature_list.md) · [Changelog](CHANGELOG.md)

![FortGraph highlights the two-call path from main through run_simulation to print_square.](assets/trace-preview.png)

## Try the sample

1. Open the viewer and save the linked sample graph as `sample_project.json`.
2. In **Build**, choose **Import JSON** and select the file.
3. In **Browse**, select `main`. Open **Inspect**, choose **Calls**, and click
   **Find path**. In **Browse**, select `math_utils::print_square`. FortGraph
   highlights the route through `simulation::run_simulation`.

## Scan your own project

The parser uses Python 3.10 or later and the standard library. From a FortGraph
checkout, scan a source directory recursively:

```bash
python3 fortran_to_workflow.py src -r --project-id my-project -o dependencies.json
```

Import the result in the viewer. Use the same project ID on later scans and
choose **Refresh from JSON** to update the graph while keeping notes, positions,
and Quick Jump entries for symbols that remain.

- **Read the structure.** Map fixed-form and free-form sources, scoped symbols,
  modules and submodules, `USE` imports, and direct `CALL` relationships.
- **Follow the evidence.** Inspect callers, dependencies, cycles, source
  locations, and separate module procedure declarations and bodies.
- **Keep your work.** Save a workspace backup with notes and layout, or export
  the graph as JSON or Graphviz DOT.

[Parser reference](docs/parser.md) · [Graph JSON schema](examples/basic/fortgraph.schema.json) · [Sample source](examples/basic/README.md)

## Use it offline

Download [the standalone HTML](https://github.com/rayanc72/FortGraph/releases/download/v1.0.0/FortGraph.html)
and open it in a desktop browser. To build the same file from a checkout, run:

```bash
python3 scripts/build_viewer.py
```

The build writes `dist/FortGraph.html`. You can also open the checkout's
`FortGraph.html` directly with its adjacent `viewer` and `vendor` directories.

## Tested on real projects

| Project | Fortran files | Nodes | Relationships |
|---|---:|---:|---:|
| Reference LAPACK v3.12.1 | 2,094 | 2,174 | 12,343 |
| Fortran stdlib v0.8.1 | 182 | 11,729 | 76,395 |

The stdlib graph includes 124 submodules. Both graphs were explored in desktop
Chrome. See the [changelog](CHANGELOG.md#measured-improvements) for the build
configurations and before-and-after measurements.

## Contributing

Issues and pull requests are welcome. Run the parser and viewer checks from the
repository root. Viewer development uses Node.js 20 or later.

```bash
python3 -m unittest discover -s tests
npm ci --ignore-scripts
npm test
```

The **Checks** workflow builds the `FortGraph-standalone` artifact.

[MIT license](LICENSE)
