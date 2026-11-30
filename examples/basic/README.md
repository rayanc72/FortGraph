# FortGraph sample project

Select **Load sample graph** in an empty workspace to explore the example.
[Open the sample in FortGraph](https://rayanc72.github.io/FortGraph/FortGraph.html?sample)

To convert the sample in your browser, save [the Fortran source](https://raw.githubusercontent.com/rayanc72/FortGraph/main/examples/basic/sample_project.f90).
In FortGraph, select **Scan Project** beside the title. In **Project Scanner**,
click **Choose files**, select the source, and click **Convert to JSON**.
Choose **Open in viewer** to explore the result. [Open FortGraph](https://rayanc72.github.io/FortGraph/FortGraph.html)

The sample contains two modules and a program. Use the bundled
[`sample_project.json`](sample_project.json) or regenerate it from the
repository root:

```bash
python3 fortran_to_workflow.py examples/basic/sample_project.f90 \
  --project-id sample -o examples/basic/sample_project.generated.json
```

Open [FortGraph](https://rayanc72.github.io/FortGraph/FortGraph.html) or the
local viewer and choose **Build → Import JSON**. In **Browse**, select
`simulation::run_simulation`. Open **Inspect** to see the call to
`math_utils::print_square` and the source location.

To trace the entire call path, select `main`, choose **Calls** in **Inspect**,
and click **Find path**. Select `math_utils::print_square` in **Browse** to
follow the route through `simulation::run_simulation`.

Add `--infer-functions` to the parser command to include the inferred call
from `print_square` to `square`.

[Fortran source](sample_project.f90) · [Graph JSON schema](fortgraph.schema.json) · [Viewer guide](../../html_feature_list.md)
