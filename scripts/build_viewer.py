#!/usr/bin/env python3
"""Build the standalone FortGraph HTML from the local viewer and vendored libraries."""

import argparse
import json
from pathlib import Path
import re


ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = re.compile(r'<script src="((?:vendor|viewer)/[^"]+)"></script>')
SCRIPT_END = re.compile(r"</script", re.IGNORECASE)
SCAN_BUNDLE = '<script type="application/json" id="source-scan-bundle">'


def standalone_html():
    page = (ROOT / "FortGraph.html").read_text(encoding="utf-8")

    def inline(match):
        script = (ROOT / match[1]).read_text(encoding="utf-8")
        script = re.sub(r"(?m)^\s*//# sourceMappingURL=.*$", "", script)
        script = SCRIPT_END.sub(lambda found: "<\\/" + found[0][2:], script)
        return f"<script>\n{script}\n</script>"

    licenses = "\n\n".join(
        path.name + "\n" + path.read_text(encoding="utf-8").strip()
        for path in sorted((ROOT / "vendor").glob("*.LICENSE"))
    )
    scan_bundle = {
        "worker": (ROOT / "viewer" / "source-worker.js").read_text(encoding="utf-8"),
        "parser": (ROOT / "fortran_to_workflow.py").read_text(encoding="utf-8"),
    }
    serialized = json.dumps(scan_bundle).replace("<", r"\u003c")
    return (SCRIPTS.sub(inline, page)
            .replace(SCAN_BUNDLE, SCAN_BUNDLE + serialized)
            .replace("</body>", f"<!--\n{licenses}\n-->\n</body>"))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("-o", "--output", type=Path, default=ROOT / "dist" / "FortGraph.html")
    args = parser.parse_args()
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(standalone_html(), encoding="utf-8")
    print(f"Wrote {args.output}")


if __name__ == "__main__":
    main()
