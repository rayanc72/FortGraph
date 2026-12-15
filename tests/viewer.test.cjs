'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const model = require('../viewer/model.js');
const workspace = require('../viewer/workspace.js');
const exportLayout = require('../viewer/export-layout.js');
const compression = require('../vendor/fflate-0.8.2.js');

const root = path.resolve(__dirname, '..');
const moduleNode = (id, title, position) => ({ id, title, type: 'module', kind: 'module', position });
const proc = (id, title, parentId) => ({ id, title, type: 'subroutine', kind: 'subroutine', parentId });
const edge = (id, source, target, kind = 'calls', label = 'CALL target') =>
  ({ id, source, target, kind, label });
const graph = (nodes, edges = [], projectId) => model.readGraph({ version: 3, nodes, edges, projectId });

test('CLI output imports and exports without changing graph relationships', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fortgraph-'));
  try {
    const python = process.env.PYTHON || 'python3';
    const output = path.join(dir, 'sample.json');
    const result = spawnSync(python, [
      path.join(root, 'fortran_to_workflow.py'), path.join(root, 'examples/basic/sample_project.f90'),
      '--project-root', root, '--project-id', 'sample', '--infer-functions', '-o', output,
    ], { encoding: 'utf-8' });
    assert.equal(result.status, 0, result.stderr);
    const original = model.readGraph(JSON.parse(fs.readFileSync(output, 'utf8')));
    const current = model.mergeGraph(workspace.fresh(), original).state;
    const exported = model.readGraph(model.exportGraph(current));
    assert.equal(exported.projectId, 'sample');
    assert.deepEqual(exported.nodes, original.nodes.map(node => ({ ...node, nature: undefined })));
    assert.deepEqual(exported.edges, original.edges);
    const sample = model.readGraph(JSON.parse(fs.readFileSync(path.join(root, 'examples/basic/sample_project.json'), 'utf8')));
    assert.deepEqual(sample.edges, original.edges.filter(relationship => relationship.kind !== 'inferred_call'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('scoped procedures survive import and parent IDs follow collisions', () => {
  const initial = model.mergeGraph(workspace.fresh(), graph([moduleNode('a', 'existing')], [], 'old')).state;
  const incoming = graph([
    moduleNode('a', 'alpha'), moduleNode('b', 'beta'), proc('p', 'step', 'a'), proc('q', 'step', 'b'),
  ], [edge('a-edge', 'a', 'p', 'contains'), edge('b-edge', 'b', 'q', 'contains')], 'new');
  const merged = model.mergeGraph(initial, incoming).state;
  const result = model.exportGraph(merged);
  assert.equal(result.nodes.length, 5);
  assert.equal(result.nodes.find(node => node.id === 'p').parentName, 'alpha');
  assert.notEqual(result.nodes.find(node => node.id === 'p').parentId, 'a');
  assert.equal(result.nodes.find(node => node.id === 'q').parentName, 'beta');
  assert.deepEqual(result.edges.map(relationship => relationship.source), [result.nodes[1].id, 'b']);
});

test('all definition sites survive graph and workspace round trips', () => {
  const locations = [{ file: 'blas/shared.f', line: 17 }, { file: 'lapack/shared.f', line: 29 }];
  const input = graph([{ ...proc('shared', 'SHARED'), site: locations[0], definitionSites: locations }]);
  const state = model.mergeGraph(workspace.fresh(), input).state;
  const restored = workspace.decode(JSON.parse(workspace.encode(state)), model);
  assert.deepEqual(model.exportGraph(restored).nodes[0].definitionSites, locations);
  assert.throws(() => graph([{ ...proc('shared', 'SHARED'), definitionSites: [{ file: 'bad.f', line: 0 }] }]),
    /invalid definition location/);
});

test('legacy graph deduplicates reciprocal containment and repairs a named parent', () => {
  const old = model.readGraph({
    version: 2,
    nodes: [moduleNode('a', 'alpha', null), { ...proc('p', 'step', 'missing'), parentName: 'alpha' }],
    edges: [
      { ...edge('one', 'p', 'a', undefined, 'in'), type: 'contains' },
      { ...edge('two', 'a', 'p', undefined, 'contains'), type: 'use' },
    ],
  });
  assert.equal(old.nodes[1].parentId, 'a');
  assert.deepEqual(old.edges, [{ id: 'one', source: 'a', target: 'p', kind: 'contains', label: 'contains', sites: [] }]);
});

test('legacy placeholder upgrades on a metadata-only import', () => {
  const old = model.readGraph({ version: 2, nodes: [{ id: 'a', title: 'target', type: 'external' }], edges: [] });
  const initial = model.mergeGraph(workspace.fresh(), old).state;
  const next = model.mergeGraph(initial, graph([moduleNode('module:target', 'target')])).state;
  assert.equal(next.customNodes.length, 1);
  assert.equal(next.customNodes[0].id, 'a');
  assert.equal(next.customNodes[0].data.nodeType, 'module');
});

test('v2 ONLY relationships recover a module dependency when the owner is known', () => {
  const old = model.readGraph({
    version: 2,
    nodes: [proc('caller', 'main'), moduleNode('a', 'alpha'), proc('p', 'step', 'a')],
    edges: [{ id: 'only', source: 'caller', target: 'p', label: 'ONLY: step', type: 'use' }],
  });
  assert.deepEqual(old.edges.map(({ target, kind }) => [target, kind]),
    [['p', 'imports_symbol'], ['a', 'uses_module']]);
});

test('invalid identities and references are rejected before any merge', () => {
  assert.throws(() => graph([moduleNode('a', 'one'), moduleNode('a', 'two')]), /Duplicate node ID/);
  assert.throws(() => graph([moduleNode('a', 'one')], [edge('e', 'a', 'missing')]), /missing node/);
  assert.throws(() => graph([proc('a', 'a', 'b'), proc('b', 'b', 'a')]), /cycle/);
  assert.throws(() => graph([moduleNode('a', 'one')], [edge('a', 'a', 'a')]), /Conflicting edge ID/);
  assert.throws(() => graph([moduleNode('a', 'one', { x: 42, y: 'NaN' })]), /invalid position/);
});

test('refresh removes obsolete scan relations and preserves another project and annotations', () => {
  const source = graph([proc('a', 'a'), proc('b', 'b'), proc('c', 'c')], [
    edge('e', 'a', 'b'), edge('f', 'a', 'c'),
  ], 'solver');
  const initial = model.mergeGraph(workspace.fresh(), source).state;
  const extra = model.mergeGraph(initial, graph([moduleNode('m', 'extra')], [], 'other')).state;
  extra.perNode = { a: 'Keep', c: 'Obsolete' };
  extra.quickJumpIds = ['a', 'c'];
  extra.nodePositions = { a: { x: 30, y: 40 } };
  const updated = graph([proc('a', 'a'), proc('b', 'b')], [edge('e', 'a', 'b')], 'solver');
  const result = model.mergeGraph(extra, updated, { refresh: true }).state;
  assert.deepEqual(result.customNodes.map(node => node.id), ['a', 'b', 'm']);
  assert.deepEqual(result.customEdges.map(relationship => relationship.id), ['e']);
  assert.deepEqual(result.perNode, { a: 'Keep' });
  assert.deepEqual(result.nodePositions.a, { x: 30, y: 40 });
  assert.deepEqual(result.quickJumpIds, ['a']);
});

test('workspace round trip retains edits and failed persistence preserves state and history', () => {
  const initial = model.mergeGraph(workspace.fresh(), graph([
    moduleNode('a', 'alpha'), proc('p', 'step', 'a'),
  ], [edge('e', 'a', 'p', 'contains')], 'project')).state;
  const session = new workspace.Session(initial, () => {});
  session.commit({
    global: 'Workspace note', perNode: { a: 'Node note' }, quickJumpIds: ['a'],
    hiddenNodeIds: ['p'], nodePositions: { a: { x: 1, y: 2 } },
  });
  const restored = workspace.decode(JSON.parse(workspace.encode(session.state)), model);
  assert.deepEqual(model.exportGraph(restored), model.exportGraph(session.state));
  assert.deepEqual(restored.perNode, { a: 'Node note' });
  assert.equal(restored.global, 'Workspace note');
  const deleted = model.cleanReferences(restored.customNodes.slice(1), restored.customEdges, restored);
  session.commit(deleted);
  assert.equal(session.state.customNodes[0].data.parentId, null);
  assert.deepEqual(session.state.quickJumpIds, []);
  session.undo();
  assert.deepEqual(session.state.quickJumpIds, ['a']);
  assert.equal(session.state.customNodes[1].data.parentId, 'a');
  session.persist = () => { throw new Error('Quota exceeded'); };
  assert.throws(() => session.redo(), /Quota exceeded/);
  assert.throws(() => session.commit({ global: 'Lost' }), /Quota exceeded/);
  assert.equal(session.state.global, 'Workspace note');
  assert.equal(session.future.length, 1);
  assert.equal(session.history.length, 1);
});

test('autosave compresses on quota pressure and restores Unicode content', () => {
  let value;
  const storage = {
    getItem: () => value ?? null,
    setItem(key, next) {
      if (next.length > 4000) throw Object.assign(new Error('Quota exceeded'), { name: 'QuotaExceededError' });
      value = next;
    },
  };
  const { session } = workspace.open(storage, model, compression);
  const note = 'Fortran workspace 🌐\n'.repeat(12000);
  session.commit({ global: note });
  assert.match(value, /^fortgraph-zlib-v1:/);
  assert.equal(workspace.open(storage, model, compression).session.state.global, note);
  session.undo();
  assert.equal(JSON.parse(value).state.global, '');
  session.redo();
  assert.equal(workspace.open(storage, model, compression).session.state.global, note);
});

test('DOT quotes labels and uses independent IDs for same-title nodes', () => {
  const input = graph([proc('a', 'calls "step"'), proc('b', 'calls "step"')], [
    edge('e', 'a', 'b', 'calls', 'literal "quote"\\file'),
  ]);
  const state = model.mergeGraph(workspace.fresh(), input).state;
  const dot = model.exportDot(state, {});
  assert.match(dot, /"a" -> "b"/);
  assert.ok(dot.includes('calls \\"step\\"'));
  const graphviz = spawnSync('dot', ['-Tdot'], { input: dot, encoding: 'utf8' });
  if (graphviz.error?.code !== 'ENOENT') assert.equal(graphviz.status, 0, graphviz.stderr);
});

test('export moves parallel labels clear of nodes and each other without moving the workspace', () => {
  const nodes = ['main', 'run'].map((id, index) => ({ id, x: index * 260, y: 0, width: 240, height: 100 }));
  const edges = [edge('a', 'main', 'run'), edge('b', 'main', 'run', 'imports_symbol', 'ONLY: target')];
  const all = { nodes, edges };
  const before = structuredClone(all);
  const snapshot = { areas: { all }, edgeSize: 11 };
  const result = exportLayout.layout(snapshot, { area: 'all', curved: true }, text => text.length * 7);
  const labels = result.edges.map(item => item.labelBox);
  const separate = (a, b) => Math.abs(a.x - b.x) >= (a.width + b.width) / 2
    || Math.abs(a.y - b.y) >= (a.height + b.height) / 2;
  for (const label of labels) {
    assert.ok(nodes.every(node => separate(node, label)));
    assert.ok(label.y - label.height / 2 >= result.bounds.y1);
    assert.ok(label.y + label.height / 2 <= result.bounds.y2);
  }
  assert.ok(separate(...labels));
  assert.deepEqual(all, before);
});

test('directed queries use dependency relationships and find real cycles', () => {
  const edges = [
    edge('layout', 'b', 'a', 'contains'), edge('e', 'a', 'b'), edge('f', 'b', 'c'), edge('use', 'm', 'n', 'uses_module'),
  ];
  assert.equal(model.dependencyQuery(edges, 'a', { cycle: true }).found, false);
  assert.deepEqual([...model.dependencyQuery(edges, 'c', { direction: 'in' }).nodeIds], ['c', 'b', 'a']);
  assert.deepEqual([...model.dependencyQuery(edges, 'a', { end: 'c' }).edgeIds].sort(), ['e', 'f']);
  assert.equal(model.dependencyQuery(edges, 'a', { end: 'c', group: 'modules' }).found, false);
  assert.equal(model.dependencyQuery([...edges, edge('real', 'c', 'a')], 'a', { cycle: true }).found, true);
});

test('module queries include imports made in contained procedures', () => {
  const original = graph([
    moduleNode('a', 'alpha'), moduleNode('b', 'beta'), proc('p', 'step', 'a'),
  ], [
    edge('contained-use', 'p', 'b', 'uses_module'),
    edge('reverse-use', 'b', 'a', 'uses_module'),
  ]);
  const state = model.mergeGraph(workspace.fresh(), original).state;
  const result = model.dependencyQuery(state.customEdges, 'a', {
    group: 'modules', cycle: true, nodes: state.customNodes,
  });
  assert.equal(result.found, true);
  assert.deepEqual([...result.nodeIds].sort(), ['a', 'b']);
  assert.deepEqual([...result.edgeIds].sort(), ['contained-use', 'reverse-use']);
});

test('submodule parents and generic overloads survive import, trace, and workspace restore', () => {
  const declarationSites = [{ file: 'src/api.fypp', line: 18 }];
  const input = graph([
    moduleNode('module:api', 'api'),
    { ...moduleNode('submodule:api:impl', 'impl'), kind: 'submodule', parentId: 'module:api' },
    { id: 'generic', type: 'symbol', kind: 'generic', title: 'solve', parentId: 'module:api' },
    { ...proc('implementation', 'solve_i4', 'submodule:api:impl'), declarationSites },
    proc('caller', 'caller'),
  ], [
    edge('parent', 'submodule:api:impl', 'module:api', 'submodule_of'),
    edge('dispatch', 'caller', 'generic', 'calls'),
    edge('specific', 'generic', 'implementation', 'generic_specific'),
  ]);
  const state = model.mergeGraph(workspace.fresh(), input).state;
  const restored = workspace.decode(JSON.parse(workspace.encode(state)), model);
  const roundtrip = model.exportGraph(restored);
  assert.equal(roundtrip.nodes[1].parentId, 'module:api');
  assert.deepEqual(roundtrip.nodes[3].declarationSites, declarationSites);
  const ancestor = model.dependencyQuery(restored.customEdges, 'implementation', {
    group: 'modules', end: 'module:api', nodes: restored.customNodes,
  });
  assert.deepEqual([...ancestor.edgeIds], ['parent']);
  const call = model.dependencyQuery(restored.customEdges, 'caller', { group: 'calls', end: 'implementation' });
  assert.deepEqual([...call.edgeIds].sort(), ['dispatch', 'specific']);
});

test('pasted USE supports qualifiers, renames, continuation and empty ONLY', () => {
  const result = model.parseUseText('USE, NON_INTRINSIC :: a, ONLY: local => &\n & remote, n ! comment\nUSE :: b, ONLY:');
  assert.deepEqual(result, { skipped: 0, uses: [
    { moduleName: 'a', nature: 'non_intrinsic', only: true, symbols: [
      { localName: 'local', remoteName: 'remote' }, { localName: 'n', remoteName: 'n' },
    ] },
    { moduleName: 'b', nature: '', only: true, symbols: [] },
  ] });
});
