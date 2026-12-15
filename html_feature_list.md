# FortGraph viewer guide

<a name="scan-fortran-sources"></a>

## Project Scanner

The optional Project Scanner converts source files to graph JSON and can
open the result in the same workspace. [Open Project Scanner](https://rayanc72.github.io/FortGraph/FortGraph.html?scan)

1. In FortGraph, select **Scan Project**, the button with the folder icon beside the title.
   This opens **Project Scanner**.
2. Choose a project folder or select individual Fortran files. A folder scan
   includes subdirectories and preserves paths relative to the selected folder.
3. Set a project ID, choose any analysis options, and click **Convert to JSON**.
4. Choose **Open in viewer** to explore the graph or **Download JSON** to save
   it for later. To update an existing scan in the viewer, reuse its project ID
   and select **Refresh the matching project** before opening it.

The scan reads files on your device and downloads its Python runtime from
jsDelivr when you click **Convert to JSON**. Use the [CLI](docs/parser.md) to
scan offline. Both scanners accept build-specific inputs such as generated or
compiler-preprocessed sources. [See Scan Project in the app](assets/source-scanner.png)

To scan locally, run this command in the directory containing `FortGraph.html`:

```bash
python3 -m http.server --bind 127.0.0.1 8000
```

Open [the local scanner](http://127.0.0.1:8000/FortGraph.html?scan). You can
serve the downloaded standalone HTML or the viewer from a checkout this way.
Open the HTML directly from disk to import and explore JSON offline.

## Load a graph

Select **Load sample graph** in an empty workspace to explore the example.
Use **Build → Import JSON** to open a graph [generated from your
sources](docs/parser.md). The viewer accepts v2 and v3 graphs.

- **Import JSON** adds graph data to the workspace. To combine separate
  codebases, give each scan a distinct `--project-id`.
- **Refresh from JSON** replaces generated relationships for the imported
  project. Reuse the original project ID to keep notes, positions, and Quick
  Jump entries for symbols that remain. Scans without an ID share the default
  project.

To sketch a graph manually, create modules and procedures in **Build**. Paste
free-form `USE` statements and choose the node they belong to. Pasted statements
support qualifiers, aliases, `ONLY` lists, and continuations.

## Follow a relationship

In **Browse**, search for a short name or a qualified name such as
`simulation::run_simulation`. Exact matches appear first. Choose a node,
then open **Inspect**.

- Select an incoming or outgoing relationship to jump to the linked node.
- Use **Parent** to navigate module and submodule ancestry.
- Look for source locations beside the node or relationship. Separate module
  procedures can show both their declarations and implementation locations.
- Pin frequently used entries to **Quick Jump** and record findings in node
  or workspace notes.

Use the relationship filter in **Inspect** to work with all dependencies,
calls, or module dependencies. **Dependencies** starts from the selected node
and follows its outgoing links. **Dependents** follows incoming links.
**Find cycle** looks for a directed cycle through the selected node.

For a path between two nodes, select a starting node, click **Find path** in
**Inspect**, then choose the destination in **Browse** or on the graph. Call
paths through a generic interface show candidate specific procedures.

Select **Pathfinder** in the toolbar, then pick a start node and a destination
on the graph or in **Browse**. Pathfinder searches all dependency types among
visible nodes and highlights the directed route with the fewest relationships.
If there is no route, pick another destination.

## Keep and share a workspace

| Control | What it saves |
|---|---|
| **Back up workspace** | Graph, notes, positions, visibility, and Quick Jump. Open it with **Restore workspace**. |
| **Export JSON** | Graph data and recorded source locations for interchange. Import it with **Import JSON**. |
| **Export DOT** | Graphviz input for rendering the graph in another tool. |
| [**Export Graph**](#export-a-figure) | A PNG or JPEG image, or a vector SVG or PDF with selectable labels. |

FortGraph autosaves in the browser. Use a workspace backup to move your work
between browser profiles. Undo and redo are available for graph edits,
including layout changes.

## Export a figure

Select **Export Graph** in the header. In Focus mode, the same button sits
beside **Exit focus**. The preview updates as you change settings and shows
the node count, edge count, and output size. You can export offline.

### Try it with the sample

1. Select **Load sample graph** in an empty workspace. In **Browse**, select
   the `math_utils` module. Set **Labels** to **1.8×** for larger text.
2. Select **Focus**, then **Export Graph**. Under **Export area**, choose
   **Selected module and members**.
3. Turn on **Include legend** and **Optimize layout**. The preview should
   show `math_utils` connected to `square` and `print_square`.
4. Choose **PNG** at **2×**, then select **Download PNG**.

[See the sample export in Focus mode](assets/export-graph.png)

### Choose what to include

Hidden nodes stay out of every export. Select a node or complete a trace
before opening the panel to make the corresponding options available.

| Export area | What appears in the figure |
|---|---|
| **Entire visible graph** | All visible nodes and their relationships, including those off screen. |
| **Current view** | The graph as framed by your current pan and zoom, with your layout preserved. |
| **Highlighted path** or **Highlighted trace** | The nodes and relationships highlighted by Pathfinder or Inspect. FortGraph selects this area automatically after a successful trace. |
| **Selected node** | The single node you selected. |
| **Selected module and members** | The module you selected, or the one containing the selected procedure, along with its members. |
| **Dependencies** or **Callers** | Outgoing dependencies or incoming calls. For a selected module, the search also starts from its members. |

### Set the frame and style

- **Aspect ratio** defaults to **16:9**. Choose **Fit graph** for the graph's
  natural proportions, or select **4:3**, **1:1**, **3:4**, or **9:16**.
  FortGraph adds space around the graph to fit the frame without stretching it.
- **Background** defaults to **White**. Choose **Current theme** to match
  the viewer or **Transparent** to leave the background unfilled. JPEG uses
  white outside the rounded corners and has no transparency option.
- **Corner radius** starts at **24 px**. Set it to **0** for square corners.
  **Padding** starts at **32 px** and controls the space around the graph.
- **Optimize layout** rearranges nodes and labels in the export only. It is
  unavailable for **Current view** or a single node. Use **Include legend**,
  **Curved edges**, and **Monochrome** to adjust the figure.

### Choose a format

| Format | When to use it |
|---|---|
| **PNG** | Save a sharp image for slides or documentation, with transparent corners. |
| **SVG** | Resize the figure for the web or edit its vector shapes and text. |
| **JPEG** | Share a fixed-size image when you need an opaque background. |
| **PDF** | Print or share a vector figure with selectable text. |

For PNG and JPEG, choose **1×**, **2×**, **4×**, or **Custom dimensions**.
Enter a width or height and FortGraph calculates the other dimension. The
limit is 8,192 pixels per side and 16 megapixels in total. Check the size
below the preview before downloading.

FortGraph uses Avenir when available. For PDF, the browser may ask for local
font access to embed Avenir. If it cannot access Avenir, FortGraph embeds
the bundled IBM Plex Sans font. The browser remembers your format and
appearance settings for the next export.

## Navigate larger graphs

Use **Fit view** to return to the overview or select a node to focus it.
Resize the sidebar when you need more room for Inspect. Large graphs use
simpler canvas styling and paged sidebar lists. Dagre and Force arrange
module groups first on large graphs.

Use **Inspect → Analysis notices** to review unresolved references and
unsupported source constructs. See the [parser reference](docs/parser.md)
for build-specific scans and analysis limits.
