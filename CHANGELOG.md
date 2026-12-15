# Changelog

## Unreleased

- **Export Graph** is available in the header and in Focus mode. Preview and
  download PNG or JPEG images, or save SVG and PDF figures with vector shapes
  and selectable labels. All four formats work offline.
  [Export guide](html_feature_list.md#export-a-figure) · [Screenshot](assets/export-graph.png)
- Export the whole visible graph or just the current view. Select a node
  to isolate its module, dependencies, or callers. You can also export a
  highlighted Pathfinder route or Inspect trace. **Optimize layout**
  rearranges the figure without moving nodes in the workspace.
- Figures default to a white 16:9 frame with rounded corners. Adjust the
  aspect ratio, background, corner radius, padding, legend, and line style.
  The browser remembers your format and appearance settings.
- The viewer and graph labels use Avenir when available. PDF exports embed
  Avenir when the browser grants access to the font and fall back to the
  bundled IBM Plex Sans otherwise.
- **Load sample graph** opens the example directly from the empty workspace,
  including in the offline standalone viewer.
- The empty workspace and the right pane link to the FortGraph GitHub repository.

## 1.1.0 - 2026-11-29

- **Project Scanner.** Select **Scan Project** beside the FortGraph title to
  convert a Fortran folder or selected files. Download v3 graph JSON or open
  the result directly in the viewer. Source files stay on your device, and
  folder scans preserve relative paths. Use GitHub Pages or serve the
  standalone viewer over localhost to scan.
  [Open Project Scanner](https://rayanc72.github.io/FortGraph/FortGraph.html?scan)
- Rescan with the same project ID and select **Refresh the matching project**
  to update the graph and keep notes on matching symbols.
- Corrected wide word spacing in the toolbar and dialogs on macOS.
- In desktop Chrome, scanning **182** build-selected Fortran stdlib v0.8.1
  files produced the same graph as the CLI, including **124 submodules**,
  **11,729 nodes**, and **76,395 relationships**.
- Restored the screenshot gallery and added a capture of **Scan Project**
  and a completed scan.
  [Screenshot gallery](README.md#screenshots)

## 1.0.0 - 2026-11-29

### Highlights

- Maps fixed-form and free-form Fortran, including scoped symbols, submodule
  ancestry, separate procedure declarations and bodies, and candidate specific
  procedures behind generic interfaces.
- Traces calls, dependencies, dependents, and cycles. Inspect shows the
  relevant file and line, including original locations from preprocessed input.
- Refreshes a project in place and preserves annotations for matching symbols.
  Workspaces support backup and restore, layout undo, and compressed autosave
  when browser storage reaches its quota.
- Adds a standalone offline viewer, validated v3 JSON export, and DOT export
  that preserves distinct same-name nodes. Existing v2 graphs remain readable.
- Keeps full-name search results first, pages long relationship lists, and
  groups large Dagre and Force layouts by module.

### Measured improvements

The timings compare development builds before and after the large-graph
rendering changes. Both runs used the same synthetic graph of **5,000 nodes
and 12,129 relationships** in desktop Chrome at 1440 × 900. The figures are
approximate elapsed times from the action to a rendered update.

| Viewer action | Before | After |
|---|---:|---:|
| Import the graph | 3.37 s | 1.36 s |
| Select a node with 983 relationships | 2.84 s | 0.18 s |
| Trace dependents | 5.15 s | 0.55 s |
| Hide that node | 2.70 s | 0.51 s |

- **Large workspace.** A graph with **10,000 nodes and 24,279 relationships**
  exceeded the browser's storage quota before the change. Compressed autosave
  let it import and survive a reload.
- **Reference LAPACK v3.12.1.** In raw-source scans of the same **2,094**
  build-selected Fortran files, unresolved-call notices with
  `--infer-functions` fell from **4,526 to 52**. The compiler-preprocessed
  scan produced **2,174 nodes and 12,343 relationships**. Verified with GNU
  Fortran, CMake, and desktop Chrome. [LAPACK release](https://github.com/Reference-LAPACK/lapack/releases/tag/v3.12.1)
- **Fortran stdlib v0.8.1.** On the same **182** generated and handwritten
  Fortran files, recognized submodules increased from **0 to 124** and
  unresolved-import notices fell from **113 to 0**. The final graph contained
  **11,729 nodes and 76,395 relationships**. Verified with a GNU Fortran CMake
  Release build using rank-4 Fypp generation and Accelerate, followed by
  import, exploration, refresh, undo, and reload in Chrome. [Fortran stdlib release](https://github.com/fortran-lang/stdlib/releases/tag/v0.8.1)

### Compatibility and checks

Graph JSON carries nodes, edges, and source evidence. Use **Back up workspace**
to include notes, visibility, and Quick Jump. The **35 automated checks**
cover the parser, graph schema, viewer, workspace recovery, and DOT export.
