'use strict';

const { performance } = require('node:perf_hooks');
const model = require('../viewer/model.js');
const workspace = require('../viewer/workspace.js');

function measure(operation) {
  const samples = [];
  for (let trial = 0; trial < 7; trial++) {
    const start = performance.now();
    operation();
    samples.push(performance.now() - start);
  }
  return samples.sort((first, second) => first - second)[3].toFixed(2);
}

for (const size of [100, 1_000, 5_000]) {
  const nodes = Array.from({ length: size }, (_, index) => ({
    id: `proc-${index}`, type: 'subroutine', kind: 'subroutine', title: `proc_${index}`,
    position: { x: (index % 50) * 300, y: Math.floor(index / 50) * 150 },
  }));
  const edges = nodes.slice(1).map((node, index) => ({
    id: `edge-${index}`, source: nodes[index].id, target: node.id, label: 'CALL', kind: 'calls',
  }));
  const json = JSON.stringify({ version: 3, projectId: 'benchmark', nodes, edges });
  const graph = model.readGraph(JSON.parse(json));
  const state = model.mergeGraph(workspace.fresh(), graph).state;
  console.log(`${size} nodes, ${edges.length} edges`, {
    importMs: measure(() => model.mergeGraph(workspace.fresh(), model.readGraph(JSON.parse(json)))),
    refreshMs: measure(() => model.mergeGraph(state, graph, { refresh: true })),
    traceMs: measure(() => model.dependencyQuery(state.customEdges, 'proc-0', { group: 'calls' })),
  });
}
