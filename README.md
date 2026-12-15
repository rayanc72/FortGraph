# FortGraph

FortGraph turns Fortran source into an interactive dependency graph. Follow a
routine to its callers, trace a module into its submodules, and inspect the
source locations behind a dependency.

[Open FortGraph](https://rayanc72.github.io/FortGraph/FortGraph.html) · [Scan Project](https://rayanc72.github.io/FortGraph/FortGraph.html?scan) · [Sample graph](https://github.com/rayanc72/FortGraph/releases/download/v1.1.0/sample_project.json) · [Screenshots](#screenshots) · [Viewer guide](html_feature_list.md) · [Changelog](CHANGELOG.md) · [Release v1.1.0](https://github.com/rayanc72/FortGraph/releases/tag/v1.1.0)

<a name="optional-browser-scanner"></a>

## Project Scanner

Select **Scan Project** beside the FortGraph title to open the optional
Project Scanner. Choose a Fortran folder or individual files and select
**Convert to JSON**. Use **Open in viewer** to explore the graph or
**Download JSON** to save it.

The scanner uses the same parser as the CLI. Source files stay on your device,
and the Python runtime downloads from jsDelivr when you start a scan.
[Open Project Scanner](https://rayanc72.github.io/FortGraph/FortGraph.html?scan) · [Scanner guide](html_feature_list.md#project-scanner)

## Try the sample

1. Open FortGraph and select **Load sample graph** in the empty workspace.
   [Open the sample in FortGraph](https://rayanc72.github.io/FortGraph/FortGraph.html?sample)
2. Select **Pathfinder**, then pick `main` as the start node and
   `math_utils::print_square` as the destination in **Browse**. FortGraph
   highlights a two-relationship route between them.
3. Select **Export Graph**. The preview opens on **Highlighted path**.
   Choose **PNG** and select **Download PNG** to save just the route.

## Export a graph

Select **Export Graph** in the header or beside **Exit focus** in Focus mode.
Preview the whole visible graph, the current view, a module, or a traced path.
The default figure has a white 16:9 background and rounded corners.

Use **PNG** or **JPEG** for a fixed image size. Choose **SVG** or **PDF**
for vector graphics with selectable labels. **Optimize layout** rearranges
the figure without moving nodes in your workspace.

[Export options and sample walkthrough](html_feature_list.md#export-a-figure) · [View the export panel](assets/export-graph.png)

## Scan from the command line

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

Download [the v1.1.0 standalone HTML](https://github.com/rayanc72/FortGraph/releases/download/v1.1.0/FortGraph.html)
and open it in a desktop browser to explore graph JSON offline. For a
standalone copy that includes **Export Graph**, build from the current checkout.

```bash
python3 scripts/build_viewer.py
```

The build writes `dist/FortGraph.html`. You can also open the checkout's
`FortGraph.html` directly with its adjacent `viewer` and `vendor` directories.
Browser scanning uses GitHub Pages or a local HTTP server. [Local scanner setup](html_feature_list.md#project-scanner)

## Tested on real projects

| Project | Fortran files | Nodes | Relationships |
|---|---:|---:|---:|
| Reference LAPACK v3.12.1 | 2,094 | 2,174 | 12,343 |
| Fortran stdlib v0.8.1 | 182 | 11,729 | 76,395 |

The stdlib graph includes 124 submodules. Both graphs were explored in desktop
Chrome. See the [changelog](CHANGELOG.md#measured-improvements) for the build
configurations and before-and-after measurements.

## Screenshots

Select an image to view it full size.

**Scan Project**

[![The blue Scan Project button in the FortGraph header and Project Scanner after a completed scan](assets/source-scanner.png)](assets/source-scanner.png)

**Export Graph in Focus mode**

[![Export Graph preview of the math_utils module and its two procedures, with a legend and a white 16:9 frame](assets/export-graph.png)](assets/export-graph.png)

| Tracing a call path | Large graph overview |
| :---: | :---: |
| [![A highlighted call path from main through run_simulation to print_square](assets/trace-preview.png)](assets/trace-preview.png) | [![A large FortGraph workspace in light theme](assets/light_theme_large.png)](assets/light_theme_large.png) |

| Dark theme | Light theme |
| :---: | :---: |
| [![FortGraph in dark theme](assets/dark_theme.png)](assets/dark_theme.png) | [![FortGraph in light theme](assets/light_theme.png)](assets/light_theme.png) |

| Inspect and add notes | Browse |
| :---: | :---: |
| [![Inspecting a node and editing its notes](assets/inspect_and_note.png)](assets/inspect_and_note.png) | [![Browsing modules and procedures](assets/browse.png)](assets/browse.png) |

| Minimal display in dark theme | Minimal display in light theme |
| :---: | :---: |
| [![Minimal display in dark theme](assets/minimal_dark.png)](assets/minimal_dark.png) | [![Minimal display in light theme](assets/light_minimal.png)](assets/light_minimal.png) |

| Highlighted nodes | Focus mode |
| :---: | :---: |
| [![Highlighted nodes in the workspace](assets/highlight.png)](assets/highlight.png) | [![Focus mode with the sidebar collapsed](assets/minimal_light_w_focus.png)](assets/minimal_light_w_focus.png) |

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
