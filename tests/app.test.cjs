'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdtempSync, readFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { JSDOM, VirtualConsole } = require('jsdom');
const Ajv = require('ajv/dist/2020');
const model = require('../viewer/model.js');
const workspace = require('../viewer/workspace.js');

const root = path.resolve(__dirname, '..');
const sample = JSON.parse(readFileSync(path.join(root, 'examples/basic/sample_project.json'), 'utf8'));

test('the schema accepts CLI data and viewer exports with unset positions', () => {
  const schema = JSON.parse(readFileSync(path.join(root, 'examples/basic/fortgraph.schema.json'), 'utf8'));
  const validate = new Ajv({ strictTypes: false }).compile(schema);
  assert.ok(validate(sample), JSON.stringify(validate.errors));
  const state = model.mergeGraph(workspace.fresh(), model.readGraph(sample)).state;
  state.nodePositions = {};
  const exported = model.exportGraph(state);
  assert.ok(validate(exported), JSON.stringify(validate.errors));
});

test('standalone viewer imports offline, keeps search focused and exposes dependency evidence', async () => {
  const temporary = mkdtempSync(path.join(tmpdir(), 'fortgraph-standalone-'));
  try {
    const output = path.join(temporary, 'FortGraph.html');
    execFileSync(process.env.PYTHON || 'python3', [
      path.join(root, 'scripts/build_viewer.py'), '-o', output,
    ]);
    const page = readFileSync(output, 'utf8');
    assert.doesNotMatch(page, /<script\b[^>]+\bsrc=/i);
    assert.match(page, /The MIT License/);
    const errors = [];
    const virtualConsole = new VirtualConsole();
    virtualConsole.on('jsdomError', error => errors.push(error.detail?.stack ?? error.message));
    const dom = new JSDOM(page, {
      url: 'https://fortgraph.test/',
      runScripts: 'dangerously',
      pretendToBeVisual: true,
      virtualConsole,
      beforeParse(window) {
        Object.assign(window, { TextEncoder, TextDecoder });
        window.matchMedia = query => ({ matches: query.includes('prefers-reduced-motion') });
        let cytoscape;
        Object.defineProperty(window, 'cytoscape', {
          configurable: true,
          get: () => cytoscape,
          set: library => {
            cytoscape = new Proxy(library, {
              apply(target, receiver, args) {
                if (typeof args[0] === 'object') {
                  args[0] = window.Object.assign(new window.Object(), args[0], { container: undefined, headless: true });
                }
                return Reflect.apply(target, receiver, args);
              },
            });
          },
        });
      },
    });
    const { window } = dom;
    try {
      const { document } = window;
      const emptyStage = document.getElementById('stage-empty');
      const sampleLink = document.getElementById('load-sample');
      const exportButton = document.getElementById('graph-export-btn');
      assert.equal(exportButton.disabled, true);
      const settings = document.getElementById('graph-export-form').elements;
      assert.equal(settings.background.value, 'white');
      assert.equal(settings.aspect.value, '16:9');
      const exporter = window.eval('FortGraphExport');
      const drawing = { content: '', colors: { background: '#ffffff' }, legendWidth: 0 };
      const layout = { width: 320, height: 1200, zoom: 1, bounds: { x1: 0, y1: 0 } };
      const options = { aspect: settings.aspect.value, radius: 24, padding: 32 };
      const frame = exporter.frame(layout, drawing, options);
      assert.equal(frame.width * 9, frame.height * 16);
      assert.ok(frame.height >= layout.height + 64);
      const capped = exporter.dimensions(frame, { format: 'png', scale: '4' });
      assert.equal(capped.limited, true);
      assert.equal(capped.width * 9, capped.height * 16);
      const fit = exporter.frame(layout, drawing, { ...options, aspect: 'auto' });
      assert.equal(fit.width, 390);
      assert.equal(fit.height, 1270);
      assert.deepEqual(JSON.parse(document.getElementById('sample-graph').textContent), sample);
      assert.ok(emptyStage.classList.contains('is-visible'));
      sampleLink.click();
      assert.match(document.getElementById('appbar-meta').textContent, /6 nodes.*9 edges/s);
      assert.equal(document.activeElement.id, 'tab-browse');
      assert.equal(emptyStage.classList.contains('is-visible'), false);
      assert.equal(exportButton.disabled, false);

      const cy = window.eval('cy');
      const main = 'program:main';
      const runSimulation = 'module:simulation/subroutine:run_simulation';
      const printSquare = 'module:math_utils/subroutine:print_square';
      const exportAreas = selectedId => window.eval(`FortGraphExportLayout.snapshot(cy, {
        selectedId: ${JSON.stringify(selectedId)}, highlight: pathResult, pathMode, state, theme,
      }).areas`);
      const moduleAreas = exportAreas('module:simulation');
      assert.deepEqual(Array.from(moduleAreas.module.nodes, node => node.id), ['module:simulation', runSimulation]);
      assert.deepEqual(Array.from(moduleAreas.callers.nodes, node => node.id), ['module:simulation', runSimulation, main]);
      assert.ok(moduleAreas.dependencies.edges.some(edge => edge.label === 'CALL print_square'));
      assert.deepEqual(Array.from(exportAreas(runSimulation).callers.edges, e => e.label), ['CALL run_simulation']);
      const selectInBrowse = id => document.querySelector(
        `#browse-results [data-node-action="select"][data-node-id="${id}"]`,
      ).click();
      document.querySelector('[data-node-action="hide"][data-node-id="module:simulation"]').click();
      const pathButton = document.getElementById('path-btn');
      const pathPrompt = document.getElementById('path-prompt');
      assert.equal(pathPrompt.textContent, '');
      pathButton.click();
      assert.equal(pathButton.textContent, 'Pathfinder');
      assert.equal(pathButton.getAttribute('aria-pressed'), 'true');
      assert.equal(pathPrompt.textContent, 'Pick a start node');
      cy.getElementById(main).emit('tap');
      assert.equal(pathPrompt.textContent, 'Pick a destination');
      selectInBrowse(printSquare);
      assert.equal(pathPrompt.textContent, 'Shortest path: 2 relationships');
      assert.deepEqual(Array.from(cy.nodes('.in-path'), node => node.id()).sort(), [printSquare, runSimulation, main]);
      assert.deepEqual(Array.from(cy.edges('.path-edge'), edge => edge.data('label')).sort(), ['CALL print_square', 'CALL run_simulation']);
      const areas = exportAreas(null);
      assert.equal(areas.all.nodes.length, 5);
      assert.deepEqual(Array.from(areas.path.edges, e => e.label).sort(), ['CALL print_square', 'CALL run_simulation']);
      assert.equal(areas.path.nodes.length, 3);
      assert.equal(areas.selected, undefined);

      cy.getElementById(runSimulation).emit('tap');
      assert.equal(pathPrompt.textContent, 'Pick a destination');
      selectInBrowse(main);
      assert.equal(pathPrompt.textContent, 'No directed path found. Pick another destination.');
      assert.equal(cy.edges('.path-edge').length, 0);
      selectInBrowse(printSquare);
      assert.equal(pathPrompt.textContent, 'Shortest path: 1 relationship');

      cy.emit('tap');
      assert.equal(pathPrompt.textContent, 'Pick a start node');
      assert.equal(cy.nodes('.in-path').length, 0);
      document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }));
      assert.equal(pathButton.getAttribute('aria-pressed'), 'false');
      assert.equal(pathPrompt.textContent, '');

      window.undo(); // Restore the module hidden for the Pathfinder check.
      window.undo();
      assert.ok(emptyStage.classList.contains('is-visible'));
      document.getElementById('tab-build').click();
      const input = document.getElementById('json-import');
      assert.ok(input, errors.join('\n'));
      Object.defineProperty(input, 'files', {
        value: [{ text: async () => JSON.stringify(sample) }],
      });
      input.dispatchEvent(new window.Event('change', { bubbles: true }));
      await new Promise(resolve => setImmediate(resolve));
      assert.match(document.getElementById('export-msg').textContent, /Imported graph/);
      assert.match(document.getElementById('appbar-meta').textContent, /6 nodes/);
      document.getElementById('tab-browse').click();
      const search = document.getElementById('node-search');
      search.focus();
      search.value = 'simulation::run';
      search.dispatchEvent(new window.Event('input', { bubbles: true }));
      assert.equal(document.activeElement, search);
      const buttons = document.querySelectorAll('#browse-results [data-node-action="select"]');
      assert.equal(buttons.length, 1);
      assert.match(buttons[0].textContent, /simulation::run_simulation/);
      buttons[0].click();
      document.getElementById('tab-inspect').click();
      assert.match(document.querySelector('.dtitle').textContent, /simulation::run_simulation/);
      assert.match(document.getElementById('panel').textContent, /sample_project\.f90:31/);
      const note = document.getElementById('nn');
      note.value = 'Checked this dependency';
      note.dispatchEvent(new window.Event('change', { bubbles: true }));
      assert.ok(window.localStorage.getItem('fortran-dep-tracker-v1').includes('Checked this dependency'));
      const dependents = [...document.querySelectorAll('#panel button')]
        .find(button => button.textContent === 'Dependents');
      dependents.click();
      assert.match(document.getElementById('panel').textContent, /1 dependents found/);
      const findPath = [...document.querySelectorAll('#panel button')]
        .find(button => button.textContent === 'Find path');
      findPath.click();
      cy.getElementById(printSquare).emit('tap');
      assert.match(document.getElementById('panel').textContent, /Shortest path has 1 relationship\(s\)/);
      const position = () => window.eval('JSON.stringify(cy.nodes().first().position())');
      const initialPosition = position();
      [...document.querySelectorAll('#toolbar button')].find(button => button.textContent === 'Dagre LR').click();
      assert.notEqual(position(), initialPosition);
      window.undo();
      assert.equal(position(), initialPosition);

      document.getElementById('tab-build').click();
      const hub = 'large-hub';
      const scope = 'scope-root';
      const procedures = Array.from({ length: 121 }, (_, index) => ({
        id: `caller-${index}`, type: 'subroutine', kind: 'subroutine', title: `caller_${index}`, parentId: scope,
      }));
      const fixture = {
        version: 3, projectId: 'large-lists',
        nodes: [{
          id: hub, type: 'subroutine', kind: 'subroutine', title: 'large_hub',
          definitionSites: [{ file: 'first.f', line: 2 }, { file: 'second.f', line: 5 }],
        }, ...procedures, { id: scope, type: 'module', kind: 'module', title: 'scope_root' }],
        edges: procedures.map(node => ({
          id: `call-${node.id}`, source: node.id, target: hub, kind: 'calls', label: 'CALL large_hub',
        })),
      };
      const largeInput = document.getElementById('json-import');
      Object.defineProperty(largeInput, 'files', {
        value: [{ text: async () => JSON.stringify(fixture) }],
      });
      largeInput.dispatchEvent(new window.Event('change', { bubbles: true }));
      await new Promise(resolve => setImmediate(resolve));
      const picker = document.getElementById('use-src');
      assert.equal(picker.options.length, 101);
      const filter = document.querySelector('[data-node-picker="use-src"]');
      filter.value = 'caller_120';
      filter.dispatchEvent(new window.Event('input', { bubbles: true }));
      assert.equal(picker.options[1].value, 'caller-120');

      document.getElementById('tab-browse').click();
      const largeSearch = document.getElementById('node-search');
      largeSearch.value = '';
      largeSearch.dispatchEvent(new window.Event('input', { bubbles: true }));
      document.querySelector('[data-browse-page="1"]').click();
      assert.equal(document.querySelectorAll('#browse-results .nli-select').length, 29);
      assert.equal(document.activeElement, document.querySelector('#browse-results .nli-select'));
      largeSearch.value = 'scope_root';
      largeSearch.dispatchEvent(new window.Event('input', { bubbles: true }));
      assert.equal(document.querySelector('#browse-results .nli-select').dataset.nodeId, scope);
      largeSearch.value = 'large_hub';
      largeSearch.dispatchEvent(new window.Event('input', { bubbles: true }));
      document.querySelector('#browse-results .nli-select').click();
      document.getElementById('tab-inspect').click();
      const definitions = document.querySelector('.dcard details');
      assert.equal(definitions.querySelector('summary').textContent, 'All definitions');
      assert.match(definitions.textContent, /first\.f:2.*second\.f:5/s);
      const incoming = document.querySelector('[data-relation-direction="incoming"]');
      assert.equal(incoming.querySelectorAll('.relation-item').length, 50);
      incoming.querySelector('[data-rel-page="1"]').click();
      assert.match(incoming.querySelector('.relation-node').textContent, /caller_50/);

      const bundle = JSON.parse(document.getElementById('source-scan-bundle').textContent);
      assert.equal(bundle.parser, readFileSync(path.join(root, 'fortran_to_workflow.py'), 'utf8'));
      assert.equal(bundle.worker, readFileSync(path.join(root, 'viewer/source-worker.js'), 'utf8'));

      const dialog = document.getElementById('source-scan-dialog');
      dialog.showModal = () => { dialog.open = true; };
      dialog.close = () => { dialog.open = false; dialog.dispatchEvent(new window.Event('close')); };
      window.URL.createObjectURL = () => 'blob:worker';
      window.URL.revokeObjectURL = () => {};
      let scan;
      window.Worker = class {
        constructor(url, options) {
          assert.equal(url, 'blob:worker');
          assert.equal(options.type, 'module');
          scan = this;
        }
        postMessage(data) { this.request = data; }
        terminate() { this.terminated = true; }
      };
      document.getElementById('tab-build').click();
      const sidebarScan = [...document.querySelectorAll('#panel button')]
        .find(button => button.textContent === 'Scan Project');
      const headerScan = document.getElementById('scan-launch');
      assert.equal(headerScan.textContent, sidebarScan.textContent);
      assert.equal(document.getElementById('source-scan-title').textContent, 'Project Scanner');
      const folderInput = document.getElementById('source-folder');
      const source = new window.File(['program main\nend program'], 'main.F90');
      Object.defineProperty(source, 'webkitRelativePath', { value: 'browser-sample/src/main.F90' });
      Object.defineProperty(folderInput, 'files', { value: [source, new window.File([], 'README.md')] });
      const startScan = launcher => {
        launcher.click();
        assert.equal(dialog.open, true);
        folderInput.dispatchEvent(new window.Event('change', { bubbles: true }));
        document.getElementById('source-infer-functions').click();
        document.getElementById('source-scan-submit').click();
      };
      startScan(headerScan);
      assert.equal(scan.request.id, 'browser-sample');
      assert.equal(scan.request.files.length, 1);
      assert.equal(scan.request.files[0].path, 'src/main.F90');
      assert.equal(scan.request.inferFunctions, true);
      document.getElementById('source-scan-close').click();
      assert.equal(scan.terminated, true);
      const result = { json: JSON.stringify({ ...sample, projectId: 'browser-sample' }) };
      scan.onmessage({ data: result });
      assert.equal(document.getElementById('source-scan-result').hidden, true);
      startScan(sidebarScan);
      scan.onmessage({ data: result });
      assert.equal(document.getElementById('source-scan-result').hidden, false);
      document.getElementById('source-open-graph').click();
      assert.equal(dialog.open, false);
      assert.equal(document.activeElement.id, 'node-search');
      assert.equal(window.eval("state.customNodes.filter(node => node.data.origin === 'project:browser-sample').length"), 6);
      assert.deepEqual(errors, []);
    } finally {
      window.eval('cy?.destroy()');
      window.close();
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});
