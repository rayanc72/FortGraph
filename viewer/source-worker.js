'use strict';

const runtimeURL = 'https://cdn.jsdelivr.net/pyodide/v314.0.8/full/';

self.onmessage = async ({ data }) => {
  let pyodide, parser;
  try {
    const { loadPyodide } = await import(runtimeURL + 'pyodide.mjs');
    [pyodide, parser] = await Promise.all([
      loadPyodide({ indexURL: runtimeURL }),
      data.parserSource ?? fetch(new URL('../fortran_to_workflow.py', self.location.href)).then(response => {
        if (!response.ok) throw new Error('Parser HTTP ' + response.status);
        return response.text();
      }),
    ]);
  } catch {
    self.postMessage({ error: 'Could not load the Python runtime or parser. Check your connection and try again.' });
    return;
  }

  try {
    self.postMessage({ progress: 'Scanning selected Fortran sources…' });
    const root = '/fortgraph-sources';
    const written = new Set();
    for (const { path, file } of data.files) {
      if (path.includes('\\') || path.includes('\0') || path.split('/').some(part => !part || part === '.' || part === '..')) {
        throw new Error('A selected file has an invalid relative path.');
      }
      if (written.has(path)) throw new Error(`More than one file is named "${path}". Choose the project folder to preserve source paths.`);
      written.add(path);
      const destination = root + '/' + path;
      pyodide.FS.mkdirTree(destination.slice(0, destination.lastIndexOf('/')));
      pyodide.FS.writeFile(destination, new Uint8Array(await file.arrayBuffer()));
    }

    pyodide.FS.writeFile('/fortgraph_parser.py', parser);
    pyodide.globals.set('source_root', root);
    pyodide.globals.set('project_id', data.id);
    pyodide.globals.set('infer_functions', data.inferFunctions);
    pyodide.globals.set('include_intrinsics', data.includeIntrinsics);
    const json = pyodide.runPython(`
import json
import sys
from pathlib import Path

sys.path.insert(0, "/")
from fortgraph_parser import GraphBuilder, collect_files

root = Path(source_root)
graph = GraphBuilder(project_root=root, project_id=project_id,
                     infer_functions=infer_functions,
                     include_intrinsic_modules=include_intrinsics)
graph.parse_files(collect_files([root], recursive=True))
json.dumps(graph.as_json(), separators=(",", ":"))
`);
    self.postMessage({ json });
  } catch (error) {
    const reason = error.message.trim().split('\n').at(-1);
    self.postMessage({ error: 'Scan failed: ' + reason });
  }
};
