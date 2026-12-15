'use strict';
const hasDagre = typeof dagre !== 'undefined' && typeof cytoscapeDagre === 'function';
if (hasDagre && typeof cytoscape === 'function') cytoscape.use(cytoscapeDagre);

const model = FortGraphModel;
const workspace = FortGraphWorkspace;
const { session, warning: storageWarning } = workspace.open({
  getItem: key => localStorage.getItem(key),
  setItem: (key, value) => localStorage.setItem(key, value),
}, model, typeof fflate === 'undefined' ? null : fflate);
let state = session.state;
let workspaceMessage = storageWarning || '';
let sidebarOpen = false;

function preference(key, fallback) {
  try { return localStorage.getItem(key) ?? fallback; }
  catch { return fallback; }
}
function savePreference(key, value) {
  try { localStorage.setItem(key, value); }
  catch { /* Keep the current display preference for this session. */ }
}
function showWorkspaceStatus(message) {
  workspaceMessage = message || storageWarning || '';
  const status = document.getElementById('workspace-status');
  status.textContent = workspaceMessage;
  status.hidden = !workspaceMessage;
}

let theme = preference('fdt-theme', 'light');
if (theme !== 'light' && theme !== 'dark') theme = 'light';

function applyTheme(value) {
  theme = value;
  document.documentElement.setAttribute('data-theme', value);
  savePreference('fdt-theme', value);
  document.getElementById('theme-btn').textContent = value === 'dark' ? '☀ Light' : '☾ Dark';
  cy.style(buildCyStyle());
  syncGraph();
  renderSidebar();
}
function toggleTheme() { applyTheme(theme === 'dark' ? 'light' : 'dark'); }

function applyState(patch, { record = true, render = true, sync = true } = {}) {
  try {
    session.commit(patch, record);
  } catch {
    showWorkspaceStatus('Could not save this change. Export a workspace backup to keep your current work.');
    return false;
  }
  const graphChanged = state.customNodes !== session.state.customNodes
    || state.customEdges !== session.state.customEdges || state.hiddenNodeIds !== session.state.hiddenNodeIds;
  state = session.state;
  showWorkspaceStatus('');
  if (graphChanged) {
    cancelLayout();
    clearTrace();
    const nodeIds = new Set(state.customNodes.map(node => node.id));
    if (!nodeIds.has(selectedId)) selectedId = null;
    resetPathSelection();
  }
  if (sync) syncGraph();
  if (render) renderSidebar();
  return true;
}

function changeHistory(action) {
  try {
    if (!session[action]()) return;
  } catch {
    showWorkspaceStatus('Could not save this change. Export a workspace backup to keep your current work.');
    return;
  }
  state = session.state;
  showWorkspaceStatus('');
  cancelLayout();
  if (selectedId && !state.customNodes.some(node => node.id === selectedId)) selectedId = null;
  clearTrace();
  resetPathSelection();
  syncGraph();
  renderSidebar();
}
function undo() { changeHistory('undo'); }
function redo() { changeHistory('redo'); }

function clearAllCache() {
  if (!confirm('Clear the graph and workspace notes? You can undo this change.')) return;
  if (!applyState(workspace.fresh())) return;
  selectedId = null;
  resetPathSelection();
  clearTrace();
  setTab('build');
}

// ── Pathfinder and dependency analysis ────────────────────────────────────────
let pathMode = false;
let pathStart = null;
let pathResult = null;

let traceStart = null;
let traceResult = null;
let traceMessage = '';
let traceGroup = 'all';

function clearTrace() {
  traceStart = null;
  traceResult = null;
  traceMessage = '';
}

function analyzeDependencies(action) {
  if (!selectedId) return;
  if (pathMode) {
    pathMode = false;
    resetPathSelection();
  }
  if (action === 'path') {
    traceStart = selectedId;
    traceResult = null;
    traceMessage = 'Select a destination in the graph or Browse.';
  } else {
    traceStart = null;
    traceResult = model.dependencyQuery(state.customEdges, selectedId, {
      group: traceGroup, direction: action === 'dependents' ? 'in' : 'out', cycle: action === 'cycle',
      nodes: state.customNodes,
    });
    traceMessage = action === 'cycle'
      ? (traceResult.found ? `Cycle through ${traceResult.nodeIds.size} node(s).` : 'No cycle through this node.')
      : `${traceResult.nodeIds.size - 1} ${action} found.`;
  }
  applyHighlight();
  renderSidebar();
}

function finishTrace(id) {
  if (!traceStart) return;
  if (id !== traceStart) {
    traceResult = model.dependencyQuery(state.customEdges, traceStart, {
      group: traceGroup, end: id, nodes: state.customNodes,
    });
    traceMessage = traceResult.found ? `Shortest path has ${traceResult.edgeIds.size} relationship(s).`
      : 'No directed path found with these filters.';
  } else {
    traceResult = null;
    traceMessage = 'Path selection cleared.';
  }
  traceStart = null;
  activeTab = 'inspect';
}



function resetPathSelection() {
  pathStart = null;
  pathResult = null;
}

function clearPath() {
  resetPathSelection();
  applyHighlight();
  renderSidebar();
}

function togglePathMode() {
  pathMode = !pathMode;
  clearTrace();
  if (!pathMode) selectedId = null;
  clearPath();
}

function selectPathNode(id) {
  if (!cy.getElementById(id).length) return;
  if (!pathStart || pathResult?.found) {
    pathStart = id;
    pathResult = null;
  } else if (id === pathStart) {
    resetPathSelection();
  } else {
    const hidden = new Set(state.hiddenNodeIds);
    const edges = hidden.size ? state.customEdges.filter(edge => !hidden.has(edge.source) && !hidden.has(edge.target))
      : state.customEdges;
    pathResult = model.dependencyQuery(edges, pathStart, { end: id });
  }
  applyHighlight();
  renderSidebar();
}

function pathPromptText() {
  if (!pathMode) return '';
  if (!pathStart) return 'Pick a start node';
  if (!pathResult) return 'Pick a destination';
  if (!pathResult.found) return 'No directed path found. Pick another destination.';
  const count = pathResult.edgeIds.size;
  return `Shortest path: ${count} ${count === 1 ? 'relationship' : 'relationships'}`;
}

// ── Keyboard shortcuts ────────────────────────────────────────────────────────
const graphExportDialog = document.getElementById('graph-export-dialog');
document.addEventListener('keydown', e => {
  if (sourceScanDialog.open || graphExportDialog.open) return;
  const tag = document.activeElement?.tagName;
  const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

  // Undo / Redo
  if (!inInput && (e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'z') {
    e.preventDefault(); e.shiftKey ? redo() : undo(); return;
  }
  // Cmd/Ctrl+H — hide selected node
  if (!inInput && (e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'h') {
    e.preventDefault();
    if (selectedId) toggleHide(selectedId);
    return;
  }
  // Delete / Backspace — delete selected node (not when typing)
  if ((e.key === 'Delete' || e.key === 'Backspace') && !inInput) {
    if (selectedId) { deleteNode(selectedId); }
    return;
  }
  // Escape — deselect / exit path mode
  if (e.key === 'Escape') {
    if (pathMode) { togglePathMode(); }
    else if (!inInput) { selectedId = null; clearTrace(); applyHighlight(); renderSidebar(); }
  }
});

// ── Cytoscape ─────────────────────────────────────────────────────────────────
let selectedId = null;
const DEFAULT_MIN_ZOOM = 0.002;
const DEFAULT_MAX_ZOOM = 3;
const DEFAULT_FIT_PADDING = 40;
const ZOOM_LOG_RANGE = Math.log(DEFAULT_MAX_ZOOM / DEFAULT_MIN_ZOOM);
function zoomToSlider(zoom) { return Math.round(100 * Math.log(zoom / DEFAULT_MIN_ZOOM) / ZOOM_LOG_RANGE); }
function sliderToZoom(value) { return DEFAULT_MIN_ZOOM * Math.exp(ZOOM_LOG_RANGE * value / 100); }

let cy;
if (typeof cytoscape !== 'function') {
  showWorkspaceStatus('The graph renderer could not load. Open the bundled offline viewer to continue.');
  throw new Error('Cytoscape is missing.');
}
cy = cytoscape({
  container: document.getElementById('cy'),
  style: buildCyStyle(),
  elements: [],
  layout: { name: 'preset' },
  minZoom: DEFAULT_MIN_ZOOM, maxZoom: DEFAULT_MAX_ZOOM,
  hideEdgesOnViewport: true,
  textureOnViewport: true,
  pixelRatio: 1,
});

function fitGraphToViewport(padding = DEFAULT_FIT_PADDING) {
  const nodes = cy.nodes();
  if (nodes.length) {
    cy.stop(true);
    cy.fit(nodes, padding);
  }
  syncZoomUi();
}

function buildCyStyle() {
  const isDark = theme === 'dark';
  const large = isLargeGraph();
  const perf = !large && state.performanceMode;
  const compact = large || perf;
  const ts = state.textScale || 1.0;
  const edgeFontSize = Math.max(8, Math.round(10 * ts));
  const edgeLabel   = isDark ? '#ffffff' : '#000000';
  const edgeLblBg   = isDark ? '#08111f' : '#ffffff';
  const pathColor   = perf ? (isDark ? '#ffffff' : '#000000') : (isDark ? '#f59e0b' : '#d97706');
  const perfBg      = isDark ? '#050505' : '#ffffff';
  const perfBorder  = isDark ? '#ffffff' : '#000000';
  const perfSoft    = isDark ? '#d4d4d4' : '#202020';
  const perfDim     = isDark ? 0.22 : 0.16;
  return [
    { selector:'node', style:{
      shape:'roundrectangle',
      'background-color': perf ? perfBg : 'data(nodeColor)',
      'border-color': perf ? perfBorder : 'data(nodeColor)',
      'border-width':1, 'border-opacity':0.24,
      label:'data(label)',
      'text-valign':'center','text-halign':'center',
      'text-wrap':'wrap','text-overflow-wrap':'anywhere','text-max-width':'data(textW)',
      'text-justification':'center',
      'line-height':1.18,
      'background-image': compact ? 'none' : 'data(iconImage)',
      'background-fit':'none',
      'background-width':'24px','background-height':'24px',
      'background-position-x':'12px','background-position-y':'12px',
      'background-repeat':'no-repeat',
      'font-family':'Avenir,"Avenir Next","Apple Color Emoji","Segoe UI Emoji",sans-serif',
      'font-size':'data(fontSize)','font-weight':600, 'min-zoomed-font-size':8,
      color: perf ? (isDark ? '#ffffff' : '#000000') : '#fff8f6',
      'text-outline-width':0,
      width:'data(w)',height:'data(h)',padding:12,
    }},
    { selector:'node[nodeType="module"]', style: compact ? {} : {
      'background-fill':'linear-gradient',
      'background-gradient-direction':'to-bottom-right',
      'background-gradient-stop-colors': isDark ? '#42a5f5 #1e88e5 #1565c0' : '#ef5350 #e53935 #8e2a2f',
      'background-gradient-stop-positions':'0% 52% 100%',
      'border-color':isDark ? '#64b5f6' : '#f06a68',
    }},
    { selector:'node[nodeType="subroutine"]', style: compact ? {} : {
      'background-fill':'linear-gradient',
      'background-gradient-direction':'to-bottom-right',
      'background-gradient-stop-colors': isDark ? '#9575cd #673ab7 #512da8' : '#f57c4d #ef6c3d #9a3d23',
      'background-gradient-stop-positions':'0% 52% 100%',
      'border-color':isDark ? '#b39ddb' : '#f79a74',
    }},
    { selector:'node[nodeType="external"]', style: compact ? {
      'border-style':'solid',
    } : {
      'background-fill':'linear-gradient',
      'background-gradient-direction':'to-bottom-right',
      'background-gradient-stop-colors': isDark ? '#26a69a #00897b #00695c' : '#ad4258 #95354a #5f2230',
      'background-gradient-stop-positions':'0% 52% 100%',
      'border-color':isDark ? '#4db6ac' : '#c7657c',
      'border-style':'solid',
    }},
    { selector:'node.sel', style:{
      'border-color':pathColor,'border-width':4,'border-opacity':1,'z-index':20,
    }},
    { selector:'node.nbr', style:{
      'border-color': perf ? perfSoft : 'data(nodeColor)','border-width':2,'border-opacity':0.85,'z-index':10,
    }},
    { selector:'node.in-path', style:{
      'border-color':pathColor,'border-width':3,'border-opacity':1,'z-index':18,
    }},
    { selector:'node.dim', style:{ opacity: perf ? perfDim : 0.15 }},
    { selector:'edge', style:{
      'curve-style':compact ? 'straight' : 'bezier',
      'target-arrow-shape':'triangle',
      'target-arrow-color': perf ? perfBorder : 'data(edgeColor)',
      'line-color': perf ? perfBorder : 'data(edgeColor)',
      'line-style':compact ? 'solid' : 'dashed',
      'line-dash-pattern':[7,4],
      'line-opacity':0.74,
      'target-arrow-fill':'filled','arrow-scale':1.1,
      width: compact ? 1.25 : 2.1, label: compact ? '' : 'data(label)',
      'font-size':edgeFontSize, 'min-zoomed-font-size':9, 'font-family':'Avenir,"Avenir Next",sans-serif',
      color: edgeLabel,
      'text-background-color':edgeLblBg,
      'text-background-opacity':perf ? 0 : 0.85,
      'text-background-padding':2,
      'text-background-shape':'roundrectangle',
    }},
    { selector:'edge[kind = "contains"]', style:{'line-style':'solid'} },
    { selector:'edge[kind = "inferred_call"]', style:{'line-style':compact ? 'solid' : 'dotted'} },
    { selector:'edge.sel-edge', style:{'line-opacity':1,width:perf ? 2.2 : 3,'z-index':15}},
    { selector:'edge.path-edge', style:{
      'line-color':pathColor,'target-arrow-color':pathColor,
      'line-opacity':1,width:perf ? 2.2 : 3,'z-index':16,
    }},
    { selector:'edge.dim', style:{ opacity: perf ? 0.04 : 0.08 }},
  ];
}

// ── Graph sync ────────────────────────────────────────────────────────────────
const TYPE_ICON = { module: '🧩', subroutine: '⚙️', external: '📦', symbol: '◆' };
function typeIcon(t){ return TYPE_ICON[t] || '•'; }
function emojiDataUri(emoji) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><text x="16" y="23" text-anchor="middle" font-size="22" font-family="Apple Color Emoji,Segoe UI Emoji,Noto Color Emoji,sans-serif">${emoji}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
const ICON_IMAGES = Object.fromEntries(Object.entries(TYPE_ICON).map(([type, icon]) => [type, emojiDataUri(icon)]));
function balancedNodeLabel(t, title, maxChars=24) {
  const raw = String(title || '');
  const parts = raw.split('_').filter(Boolean);

  // Split unusually long tokens so no single segment can overflow.
  const tokens = [];
  parts.forEach((part, i) => {
    const suffix = i < parts.length - 1 ? '_' : '';
    const token = part + suffix;
    if (token.length <= maxChars) tokens.push(token);
    else {
      for (let p = 0; p < token.length; p += maxChars)
        tokens.push(token.slice(p, p + maxChars));
    }
  });

  if (!tokens.length) return { label: '', lines: [''] };

  // Greedy packing followed by a small balancing pass produces centered,
  // similarly sized lines instead of a long first line and tiny last line.
  const lines = [];
  let line = '';
  tokens.forEach(token => {
    if (!line || (line + token).length <= maxChars) line += token;
    else { lines.push(line); line = token; }
  });
  if (line) lines.push(line);

  for (let i = lines.length - 1; i > 0; i--) {
    const prevTokens = lines[i - 1].match(/[^_]+_?/g) || [lines[i - 1]];
    while (prevTokens.length > 1) {
      const moved = prevTokens[prevTokens.length - 1];
      const candidatePrev = prevTokens.slice(0, -1).join('');
      const candidateCurr = moved + lines[i];
      if (candidateCurr.length > maxChars) break;
      const oldDiff = Math.abs(lines[i - 1].length - lines[i].length);
      const newDiff = Math.abs(candidatePrev.length - candidateCurr.length);
      if (newDiff >= oldDiff) break;
      prevTokens.pop();
      lines[i - 1] = candidatePrev;
      lines[i] = candidateCurr;
    }
  }

  return { label: lines.join('\n'), lines };
}
function typeInitial(type){ return { module: 'M', subroutine: 'P', external: 'E', symbol: 'S' }[type]; }

let graphIndex;
let largeCanvas = false;
const drawnNodes = new Map();
const drawnEdges = new Map();

function isLargeGraph() {
  return state.customNodes.length >= 1500 || state.customEdges.length >= 4000;
}

function indexGraph() {
  const { customNodes: nodeList, customEdges: edgeList } = state;
  if (graphIndex?.nodeList === nodeList && graphIndex.edgeList === edgeList) return graphIndex;
  const nodes = new Map();
  const outgoing = new Map();
  const incoming = new Map();
  const types = { module: 0, submodule: 0, subroutine: 0, external: 0, symbol: 0 };
  const byType = { module: [], defined: [] };
  for (const node of nodeList) {
    nodes.set(node.id, node);
    types[node.data.kind === 'submodule' ? 'submodule' : node.data.nodeType]++;
    if (node.data.nodeType === 'module') byType.module.push(node);
    if (node.data.nodeType !== 'external') byType.defined.push(node);
  }
  function record(map, id, edge) {
    if (!map.has(id)) map.set(id, []);
    map.get(id).push(edge);
  }
  for (const edge of edgeList) {
    record(outgoing, edge.source, edge);
    record(incoming, edge.target, edge);
  }
  const degree = id => (outgoing.get(id)?.length ?? 0) + (incoming.get(id)?.length ?? 0);
  let maxDegree = 1;
  for (const id of nodes.keys()) maxDegree = Math.max(maxDegree, degree(id));
  return { nodeList, edgeList, nodes, outgoing, incoming, degree, maxDegree, types, byType, titles: new Map() };
}

function defaultPosition(index) {
  return { x: 140 + (index % 6) * 280, y: 100 + Math.floor(index / 6) * 150 };
}

function readPosition(node) {
  const { x, y } = node.position();
  return { x, y };
}

function syncGraph() {
  graphIndex = indexGraph();
  const large = isLargeGraph();
  const hidden = new Set(state.hiddenNodeIds);
  const isDark = theme === 'dark';
  const scale = state.textScale || 1;
  const colors = isDark
    ? { module: '#42a5f5', subroutine: '#9575cd', external: '#26a69a', symbol: '#d5a150',
      contains: '#9575cd', submodule_of: '#88b9fa', uses_module: '#42a5f5', imports_symbol: '#d5a150',
      calls: '#26a69a', inferred_call: '#68c3bc', generic_specific: '#c9a2ed' }
    : { module: '#ef5350', subroutine: '#d0553f', external: '#ad4258', symbol: '#87571f',
      contains: '#9e4e60', submodule_of: '#426fa5', uses_module: '#c14f40', imports_symbol: '#9e6622',
      calls: '#376f65', inferred_call: '#537777', generic_specific: '#7361a3' };

  cy.batch(() => {
    if (largeCanvas !== large) {
      largeCanvas = large;
      document.body.classList.toggle('large-graph', large);
      cy.style(buildCyStyle());
    }
    const removedNodes = cy.nodes().filter(node => hidden.has(node.id()) || !graphIndex.nodes.has(node.id()));
    for (const node of removedNodes) drawnNodes.delete(node.id());
    cy.remove(removedNodes);

    const newNodes = [];
    const maxChars = Math.max(16, Math.round(25 / Math.max(1, scale * 0.72)));
    const maxDegree = graphIndex.maxDegree;
    state.customNodes.forEach((node, index) => {
      const { id, data: { title, nodeType } } = node;
      if (hidden.has(id)) return;
      const element = cy.getElementById(id);
      const position = state.nodePositions[id] ?? defaultPosition(index);
      const relativeDegree = graphIndex.degree(id) / maxDegree;
      const cacheKey = JSON.stringify([title, nodeType, relativeDegree, scale, theme]);
      if (!element.length || drawnNodes.get(id) !== cacheKey) {
        const fontSize = Math.round((11 + relativeDegree * 4) * scale);
        const wrapped = balancedNodeLabel(nodeType, title, maxChars);
        const longestLine = Math.max(...wrapped.lines.map(line => line.length));
        const minWidth = Math.round((120 + relativeDegree * 120) * Math.max(1, scale * 0.85 + 0.15));
        const width = Math.min(390, Math.max(minWidth, Math.ceil(longestLine * fontSize * 0.59 + 44)));
        const height = Math.max(Math.round(48 + relativeDegree * 28), Math.ceil(wrapped.lines.length * fontSize * 1.55 + 38));
        const data = { label: wrapped.label, nodeType, iconImage: ICON_IMAGES[nodeType], nodeColor: colors[nodeType],
          fontSize, w: width, h: height, textW: Math.max(96, width - 52) };
        if (element.length) element.data(data);
        else newNodes.push({ group: 'nodes', data: { id, ...data }, position: { ...position } });
        drawnNodes.set(id, cacheKey);
      }
      if (element.length && !activeLayout
        && (element.position('x') !== position.x || element.position('y') !== position.y)) element.position(position);
    });
    if (newNodes.length) cy.add(newNodes);

    const visibleEdges = new Set();
    const newEdges = [];
    for (const edge of state.customEdges) {
      const { id, source, target, label, kind } = edge;
      if (hidden.has(source) || hidden.has(target)) continue;
      visibleEdges.add(id);
      const element = cy.getElementById(id);
      if (element.length && drawnEdges.get(id)?.edge === edge && drawnEdges.get(id).theme === theme) continue;
      const data = { label, kind, edgeColor: colors[kind] ?? '#8893a4' };
      if (!element.length) newEdges.push({ group: 'edges', data: { id, source, target, ...data } });
      else if (element.data('source') !== source || element.data('target') !== target) {
        element.move({ source, target }).data(data);
      } else element.data(data);
      drawnEdges.set(id, { edge, theme });
    }
    cy.remove(cy.edges().filter(edge => !visibleEdges.has(edge.id())));
    if (newEdges.length) cy.add(newEdges);
    for (const id of drawnEdges.keys()) if (!visibleEdges.has(id)) drawnEdges.delete(id);
  });
  applyHighlight();
}

let highlighted = new Map();
function applyHighlight() {
  const next = new Map();
  function mark(elements, category) {
    for (const element of elements) next.set(element.id(), { element, category });
  }
  function dimOthers(nodes, edges) {
    if (largeCanvas) return;
    mark(cy.nodes().not(nodes), 'dim');
    mark(cy.edges().not(edges), 'dim');
  }

  const result = pathMode ? pathResult : traceResult;
  if (result || (pathMode && pathStart)) {
    const edges = result ? cy.edges().filter(edge => result.edgeIds.has(edge.id())) : cy.collection();
    const nodes = result
      ? cy.nodes().filter(node => result.nodeIds.has(node.id())).union(edges.connectedNodes())
      : cy.getElementById(pathStart);
    dimOthers(nodes, edges);
    mark(nodes, 'in-path');
    mark(edges, 'path-edge');
  } else if (!pathMode && selectedId) {
    const selected = cy.getElementById(selectedId);
    if (selected.length) {
      const edges = selected.connectedEdges();
      const neighbors = edges.connectedNodes().not(selected);
      dimOthers(selected.union(neighbors), edges);
      mark(neighbors, 'nbr');
      mark(edges, 'sel-edge');
      mark(selected, 'sel');
    }
  }

  const removing = new Map();
  const adding = new Map();
  function enqueue(queue, item) {
    if (!queue.has(item.category)) queue.set(item.category, []);
    queue.get(item.category).push(item.element);
  }
  for (const [id, item] of highlighted) {
    if (next.get(id)?.category !== item.category && !item.element.removed()) enqueue(removing, item);
  }
  for (const [id, item] of next) {
    const previous = highlighted.get(id);
    if (previous?.element !== item.element || previous.category !== item.category) enqueue(adding, item);
  }
  if (removing.size || adding.size) cy.batch(() => {
    for (const [category, elements] of removing) cy.collection(elements).removeClass(category);
    for (const [category, elements] of adding) cy.collection(elements).addClass(category);
  });
  highlighted = next;
}

const dragStart = new Map();
cy.on('grab', 'node', event => dragStart.set(event.target.id(), readPosition(event.target)));
cy.on('dragfree', 'node', event => {
  const id = event.target.id();
  const previous = dragStart.get(id);
  dragStart.delete(id);
  const position = readPosition(event.target);
  if (previous?.x === position.x && previous.y === position.y) return;
  if (!applyState({ nodePositions: { ...state.nodePositions, [id]: position } }, { render: false, sync: false }) && previous) {
    event.target.position(previous);
  }
});
cy.on('zoom', syncZoomUi);

cy.on('tap','node',e=>{
  const id=e.target.id();
  if (pathMode) {
    selectPathNode(id);
    return;
  }
  if (traceStart) finishTrace(id);
  else clearTrace();
  selectedId = id;
  if (isMobileLayout()) {
    activeTab = 'inspect';
    toggleSidebar(true);
  }
  applyHighlight();
  renderSidebar();
});
cy.on('tap',e=>{
  if (e.target===cy) {
    if (pathMode) { clearPath(); return; }
    selectedId=null; clearTrace(); applyHighlight(); renderSidebar();
  }
});

// ── Layouts ───────────────────────────────────────────────────────────────────
const LAYOUTS = {
  'dagre-lr': { name:'dagre', rankDir:'LR', nodeSep:40, rankSep:120, edgeSep:20, animate:true, animationDuration:400 },
  'dagre-tb': { name:'dagre', rankDir:'TB', nodeSep:40, rankSep:100, edgeSep:20, animate:true, animationDuration:400 },
  'cose':     { name:'cose', animate:true, animationDuration:600, idealEdgeLength:150, nodeRepulsion:8000, padding:40 },
  'breadth':  { name:'breadthfirst', directed:true, animate:true, animationDuration:400, spacingFactor:1.4, padding:40 },
  'circle':   { name:'circle', animate:true, animationDuration:400, padding:40, spacingFactor:1.2 },
  'concentric':{ name:'concentric', animate:true, animationDuration:400, padding:40, minNodeSpacing:30,
                  concentric: n=>n.degree(), levelWidth: ()=>3 },
  'grid':     { name:'grid', animate:true, animationDuration:400, padding:40, rows:undefined },
};
let activeLayout = null;
function cancelLayout() {
  const oldLayout = activeLayout;
  activeLayout = null;
  oldLayout?.stop();
}
function saveLayoutPositions(positions, message) {
  if (!applyState({ nodePositions: positions }, { render: false, sync: false })) {
    syncGraph();
    return;
  }
  fitGraphToViewport();
  if (message) showWorkspaceStatus(message);
}

function runGroupedLayout(options, message) {
  const owners = model.owningModules(state.customNodes);
  const groups = new Map();
  const groupForNode = new Map();
  for (const node of cy.nodes()) {
    // Standalone procedures share a grid separate from declared module groups.
    const owner = owners.get(node.id()) ?? null;
    if (!groups.has(owner)) groups.set(owner, { id: 'group-' + groups.size, nodes: [] });
    const group = groups.get(owner);
    group.nodes.push(node);
    groupForNode.set(node.id(), group.id);
  }
  const dimensions = new Map();
  const elements = [];
  for (const { id, nodes } of groups.values()) {
    const columns = Math.ceil(Math.sqrt(nodes.length));
    let cellWidth = 0;
    let cellHeight = 0;
    for (const node of nodes) {
      cellWidth = Math.max(cellWidth, node.outerWidth() + 48);
      cellHeight = Math.max(cellHeight, node.outerHeight() + 40);
    }
    const width = columns * cellWidth;
    const height = Math.ceil(nodes.length / columns) * cellHeight;
    dimensions.set(id, { columns, cellWidth, cellHeight, width, height });
    elements.push({ data: { id, width: width + 96, height: height + 96 } });
  }

  const links = new Set();
  for (const edge of cy.edges()) {
    const source = groupForNode.get(edge.data('source'));
    const target = groupForNode.get(edge.data('target'));
    const key = source + '/' + target;
    if (source === target || links.has(key)) continue;
    links.add(key);
    elements.push({ data: { id: 'link-' + links.size, source, target } });
  }
  const fastGrid = groups.size > 250 || links.size > 1800 || groups.size === 1;
  const graph = cytoscape({
    headless: true, styleEnabled: true, elements,
    style: [{ selector: 'node', style: { width: 'data(width)', height: 'data(height)' } }],
  });
  const positions = { ...state.nodePositions };
  try {
    const layout = fastGrid ? { name: 'grid', avoidOverlap: true } : options;
    graph.layout({ ...layout, animate: false, fit: false }).run();
    for (const { id, nodes } of groups.values()) {
      const center = graph.getElementById(id).position();
      const { columns, cellWidth, cellHeight, width, height } = dimensions.get(id);
      nodes.forEach((node, index) => {
        positions[node.id()] = {
          x: center.x - width / 2 + (index % columns + 0.5) * cellWidth,
          y: center.y - height / 2 + (Math.floor(index / columns) + 0.5) * cellHeight,
        };
      });
    }
  } finally {
    graph.destroy();
  }
  cy.nodes().positions(node => positions[node.id()]);
  saveLayoutPositions(positions, fastGrid
    ? 'Large graph arranged in a grid, grouped by module.'
    : message || 'Large graph layout grouped by module.');
}

function runLayout(name, message) {
  const options = LAYOUTS[name];
  if (!options || !cy.nodes().length) return;
  const fallback = options.name === 'dagre' && !hasDagre;
  const layout = fallback ? LAYOUTS.breadth : options;
  if (fallback) message = 'Dagre is unavailable. Using the Breadth layout.';
  cancelLayout();
  try {
    if (largeCanvas && ['dagre', 'cose'].includes(options.name)) {
      runGroupedLayout(layout, message);
      return;
    }

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const running = cy.layout({ ...layout, animate: layout.animate && !reducedMotion && !largeCanvas });
    activeLayout = running;
    running.one('layoutstop', () => {
      if (activeLayout !== running) return;
      activeLayout = null;
      const positions = { ...state.nodePositions };
      cy.nodes().forEach(node => { positions[node.id()] = readPosition(node); });
      saveLayoutPositions(positions, message);
    });
    running.run();
  } catch {
    cancelLayout();
    if (name === 'grid') {
      syncGraph();
      showWorkspaceStatus('The layout could not finish. Previous node positions were restored.');
    } else {
      runLayout('grid', 'The requested layout could not finish. Used Grid.');
    }
  }
}

// ── Data helpers ──────────────────────────────────────────────────────────────
function newId(prefix) {
  const suffix = globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2);
  return `${prefix}-${suffix}`;
}
function manualNode(title, nodeType, kind, parentId = null) {
  return { id: newId('node'), data: { title, nodeType, kind, parentId, manual: true } };
}
function connect(edges, source, target, kind, label) {
  const edge = { source, target, kind, label, sites: [] };
  if (!edges.some(current => model.edgeKey(current) === model.edgeKey(edge))) {
    edges.push({ id: newId('edge'), ...edge });
  }
}
function sameTitle(node, title) {
  return (node.data.sourceTitle ?? node.data.title).toLowerCase() === title.toLowerCase();
}

// ── Sidebar ───────────────────────────────────────────────────────────────────
const DEFAULT_SIDEBAR_WIDTH = 360;
const MIN_SIDEBAR_WIDTH = 320;
const MAX_SIDEBAR_WIDTH = 680;
let activeTab='build', nodeQuery='', sidebarCollapsed=false;
const BROWSE_PAGE_SIZE = 100;
let browsePage = 0;
let sidebarWidth = Number(preference('fdt-sidebar-width', '')) || DEFAULT_SIDEBAR_WIDTH;
function isMobileLayout(){ return window.matchMedia('(max-width: 980px)').matches; }
function toggleSidebar(force){
  sidebarOpen = typeof force === 'boolean' ? force : !sidebarOpen;
  document.body.classList.toggle('sidebar-open', sidebarOpen && isMobileLayout());
}
function clampSidebarWidth(width) {
  const maxAllowed = Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, window.innerWidth - 280));
  return Math.max(MIN_SIDEBAR_WIDTH, Math.min(maxAllowed, width));
}
function applySidebarWidth() {
  sidebarWidth = clampSidebarWidth(sidebarWidth || DEFAULT_SIDEBAR_WIDTH);
  document.documentElement.style.setProperty('--sidebar-w', `${sidebarWidth}px`);
  savePreference('fdt-sidebar-width', String(sidebarWidth));
}
function applySidebarCollapsed() {
  document.body.classList.toggle('sidebar-collapsed', sidebarCollapsed && !isMobileLayout());
  const toggle = document.getElementById('sidebar-toggle');
  if (toggle) {
    toggle.setAttribute('aria-expanded', String(!sidebarCollapsed));
    toggle.textContent = sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar';
    toggle.setAttribute('aria-label', sidebarCollapsed ? 'Expand inspector' : 'Collapse inspector');
  }
}
function initSidebarResize() {
  const handle = document.getElementById('sidebar-resize');
  if (!handle) return;
  const stopDrag = () => {
    handle.classList.remove('dragging');
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', stopDrag);
  };
  const onMove = (event) => {
    if (isMobileLayout() || sidebarCollapsed) return;
    sidebarWidth = clampSidebarWidth(window.innerWidth - event.clientX);
    applySidebarWidth();
    if (cy) {
      cy.resize();
    }
  };
  handle.addEventListener('pointerdown', event => {
    if (isMobileLayout() || sidebarCollapsed) return;
    event.preventDefault();
    handle.classList.add('dragging');
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', stopDrag);
  });
}
function toggleSidebarCollapsed(force) {
  sidebarCollapsed = typeof force === 'boolean' ? force : !sidebarCollapsed;
  applySidebarCollapsed();
}
function setTab(t){
  activeTab=t;
  renderSidebar();
  if (isMobileLayout()) toggleSidebar(true);
}
window.addEventListener('resize', ()=>{
  document.body.classList.toggle('sidebar-open', sidebarOpen && isMobileLayout());
  applySidebarWidth();
  applySidebarCollapsed();
  cy.resize();
});

const TABS=[['build','Build'],['browse','Browse'],['inspect','Inspect']];

function graphStats(){
  const total = state.customNodes.length;
  const hidden = state.hiddenNodeIds.length;
  const visible = Math.max(0, total - hidden);
  const { module: modules, submodule: submodules, subroutine: subs, external, symbol: symbols } = graphIndex.types;
  return { total, hidden, visible, modules, submodules, subs, external, symbols, edges: state.customEdges.length };
}

function renderStageEmptyState() {
  const empty = document.getElementById('stage-empty');
  if (!empty) return;
  empty.classList.toggle('is-visible', state.customNodes.length === 0);
}

function renderAppChrome(){
  const stats = graphStats();
  const appMeta = document.getElementById('appbar-meta');
  const appControls = document.getElementById('appbar-controls');
  const sideMeta = document.getElementById('sidebar-meta');
  const legend = document.getElementById('legend');
  const perfBtn = document.getElementById('perf-btn');
  const focusBtn = document.getElementById('focus-btn');
  const graphExportBtn = document.getElementById('graph-export-btn');
  const pathBtn = document.getElementById('path-btn');
  const pathPrompt = document.getElementById('path-prompt');
  const zoomLevel = cy ? cy.zoom() : 1;
  document.body.classList.toggle('focus-on', state.focusMode);
  document.body.classList.toggle('performance-mode', Boolean(state.performanceMode));
  graphExportBtn.disabled = stats.visible === 0;
  if (perfBtn) {
    perfBtn.classList.toggle('on', Boolean(state.performanceMode));
    perfBtn.setAttribute('aria-pressed', String(state.performanceMode));
    perfBtn.textContent = state.performanceMode ? 'Minimal on' : 'Minimal';
  }
  if (focusBtn) {
    focusBtn.classList.toggle('on', Boolean(state.focusMode));
    focusBtn.setAttribute('aria-pressed', String(state.focusMode));
    focusBtn.textContent = state.focusMode ? 'Exit focus' : 'Focus';
  }
  if (pathBtn) {
    pathBtn.classList.toggle('on', Boolean(pathMode));
    pathBtn.setAttribute('aria-pressed', String(pathMode));
  }
  const prompt = pathPromptText();
  if (pathPrompt.textContent !== prompt) pathPrompt.textContent = prompt;
  appMeta.innerHTML = `
    <strong>${stats.total}</strong> nodes <span class="meta-sep">|</span>
    <strong>${stats.visible}</strong> visible <span class="meta-sep">|</span>
    <strong>${stats.hidden}</strong> hidden <span class="meta-sep">|</span>
    <strong>${stats.edges}</strong> edges`;
  if (!appControls.children.length) {
    appControls.innerHTML = `
      <div class="appbar-control-row">
        <div class="appbar-slider">
          <label for="text-scale-slider">Labels</label>
          <input id="text-scale-slider" type="range" min="0.7" max="2.2" step="0.1" value="${(state.textScale || 1.0).toFixed(1)}" oninput="previewTextScale(parseFloat(this.value))" onchange="setTextScale(parseFloat(this.value))"/>
          <span class="appbar-slider-value" id="text-scale-value">${(state.textScale || 1.0).toFixed(1)}×</span>
        </div>
      </div>
      <div class="appbar-control-row">
        <div class="appbar-slider">
          <label for="zoom-slider">Zoom</label>
          <input id="zoom-slider" type="range" min="0" max="100" step="1" value="${zoomToSlider(zoomLevel)}" oninput="setZoomLevel(sliderToZoom(Number(this.value)))"/>
          <span class="appbar-slider-value" id="zoom-value">${formatZoom(zoomLevel)}×</span>
        </div>
      </div>`;
  }
  syncZoomUi();
  const labelInput = document.getElementById('text-scale-slider');
  labelInput.value = state.textScale;
  previewTextScale(state.textScale);
  sideMeta.innerHTML = `
    <div class="meta-chip"><strong>${stats.modules}</strong> modules</div>
    ${stats.submodules ? `<div class="meta-chip"><strong>${stats.submodules}</strong> submodules</div>` : ''}
    <div class="meta-chip"><strong>${stats.subs}</strong> procedures</div>
    <div class="meta-chip"><strong>${stats.symbols}</strong> symbols</div>
    <div class="meta-chip"><strong>${stats.external}</strong> external</div>
    <div class="meta-chip"><strong>${selectedId?'1':'0'}</strong> selected</div>`;
  legend.innerHTML = `
    <div class="key-chip"><span class="leg-dot" style="background:var(--accent-m)"></span>🧩 Module</div>
    <div class="key-chip"><span class="leg-dot" style="background:var(--accent-s)"></span>⚙️ Procedure</div>
    <div class="key-chip">◆ Symbol</div>
    <div class="key-chip"><span class="leg-dot" style="background:var(--accent-e)"></span>📦 External</div>`;
}

function renderSidebar() {
  const panel = document.getElementById('panel');
  const focused = panel.contains(document.activeElement) ? document.activeElement : null;
  renderAppChrome();
  renderStageEmptyState();
  for (const tab of document.querySelectorAll('#tabs [role="tab"]')) {
    const active = tab.dataset.tab === activeTab;
    tab.classList.toggle('on', active);
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
  }
  panel.setAttribute('aria-labelledby', 'tab-' + activeTab);
  const render = { build: renderBuildTab, browse: renderBrowseTab, inspect: renderInspectTab }[activeTab];
  panel.innerHTML = render();
  if (focused?.dataset.nodeAction) {
    const next = Array.from(panel.querySelectorAll('[data-node-action]')).find(button =>
      button.dataset.nodeAction === focused.dataset.nodeAction && button.dataset.nodeId === focused.dataset.nodeId);
    next?.focus({ preventScroll: true });
  } else if (focused?.id) {
    const next = document.getElementById(focused.id);
    next?.focus({ preventScroll: true });
    if (next?.matches('input[type="search"], textarea')) {
      next.setSelectionRange(focused.selectionStart, focused.selectionEnd);
    }
  }
  renderToolbar();
}

function bindSidebar() {
  const tabs = document.getElementById('tabs');
  tabs.innerHTML = TABS.map(([id, label]) =>
    `<button class="tab" role="tab" id="tab-${id}" data-tab="${id}" aria-controls="panel" type="button">${label}</button>`
  ).join('');
  tabs.addEventListener('click', event => {
    const button = event.target.closest('[data-tab]');
    if (button) setTab(button.dataset.tab);
  });
  tabs.addEventListener('keydown', event => {
    const offset = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    const index = TABS.findIndex(([id]) => id === activeTab);
    const next = offset ? (index + offset + TABS.length) % TABS.length
      : { Home: 0, End: TABS.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    setTab(TABS[next][0]);
    document.getElementById('tab-' + activeTab).focus();
  });

  const panel = document.getElementById('panel');
  panel.addEventListener('click', event => {
    const pagination = event.target.closest('[data-rel-page]');
    if (pagination) {
      const area = pagination.closest('[data-relation-direction]');
      const direction = area.dataset.relationDirection;
      relationPages[direction] += Number(pagination.dataset.relPage);
      const control = pagination.dataset.relPage;
      area.innerHTML = renderRelationPage(selectedId, direction);
      (area.querySelector(`[data-rel-page="${control}"]:enabled`) ?? area.querySelector('.relation-node'))?.focus();
      return;
    }
    const browseButton = event.target.closest('[data-browse-page]');
    if (browseButton) {
      browsePage += Number(browseButton.dataset.browsePage);
      const results = document.getElementById('browse-results');
      results.innerHTML = renderBrowseResults();
      results.querySelector('.nli-select')?.focus();
      return;
    }
    const button = event.target.closest('button[data-node-action]');
    if (!button) return;
    const actions = {
      select: selectNodeById, hide: toggleHide, rename: renameNode, delete: deleteNode,
      'add-jump': addToQuickJump, 'remove-jump': removeFromQuickJump,
    };
    actions[button.dataset.nodeAction]?.(button.dataset.nodeId);
  });
  panel.addEventListener('input', event => {
    if (event.target.id === 'node-search') {
      nodeQuery = event.target.value;
      browsePage = 0;
      document.getElementById('browse-results').innerHTML = renderBrowseResults();
    }
    const picker = event.target.dataset.nodePicker;
    if (picker && Object.hasOwn(nodePickers, picker)) {
      const select = document.getElementById(picker);
      const { options, count } = pickerOptions(picker, event.target.value, select.value);
      select.innerHTML = options;
      document.getElementById(picker + '-count').textContent = count;
    }
  });
  panel.addEventListener('change', event => {
    if (event.target.id === 'gn' || event.target.id === 'nn') editNote(event.target);
  });
}

// ── Build tab ────────────────────────────────────────────────────────────────
const PICKER_LIMIT = 100;
const nodePickers = {
  'sub-par': { group: 'module', label: 'Filter parent modules', empty: '— parent module (optional) —' },
  'use-src': { group: 'defined', label: 'Filter nodes for imports', empty: '— attach to node —' },
};

function pickerOptions(id, query, selectedId) {
  const picker = nodePickers[id];
  const nodes = graphIndex.byType[picker.group];
  const needle = query.trim().toLowerCase();
  const matching = matchingNodes(nodes, needle);
  const items = matching.slice(0, PICKER_LIMIT);
  const selected = graphIndex.nodes.get(selectedId);
  if (selected && !items.includes(selected)) items.unshift(selected);
  const options = `<option value="">${picker.empty}</option>` + items.map(node =>
    `<option value="${esc(node.id)}"${node.id === selectedId ? ' selected' : ''}>${typeIcon(node.data.nodeType)} ${esc(qualifiedTitle(node))}</option>`
  ).join('');
  const count = matching.length > PICKER_LIMIT ? `Showing ${PICKER_LIMIT} of ${matching.length}. Refine the filter for more results.`
    : needle ? `${matching.length} matching node(s).` : '';
  return { options, count };
}

function renderPicker(id, label) {
  const picker = nodePickers[id];
  const { options, count } = pickerOptions(id, '', '');
  const searchable = graphIndex.byType[picker.group].length > PICKER_LIMIT;
  return `${searchable ? `<input type="search" class="fi" data-node-picker="${id}" aria-label="${picker.label}" placeholder="${picker.label}…"/>` : ''}
    <select class="fi" id="${id}" aria-label="${label}">${options}</select>
    ${searchable ? `<small id="${id}-count" role="status">${count}</small>` : ''}`;
}

function renderBuildTab(){
  return `
<section class="panel-section">
  <button class="btn btn-primary btn-full" type="button" aria-haspopup="dialog" aria-controls="source-scan-dialog"
    onclick="sourceScanDialog.showModal()">Scan Project</button>
</section>
<section class="panel-section">
  <div class="section-head"><div class="section-title">Create nodes</div></div>
  <label class="lbl" for="mod-inp">Module</label>
  <div class="row">
    <input class="fi" id="mod-inp" placeholder="e.g. physics_mod" onkeydown="if(event.key==='Enter')addModule()"/>
    <button class="btn" onclick="addModule()">Add</button>
  </div>
  <label class="lbl" for="sub-inp">Subroutine</label>
  <div class="row"><input class="fi" id="sub-inp" placeholder="e.g. compute_flux" onkeydown="if(event.key==='Enter')addSubroutine()"/></div>
  <div class="row">
    <div class="node-picker">${renderPicker('sub-par', 'Parent module')}</div>
  </div>
  <div class="row"><button class="btn" style="flex:1" onclick="addSubroutine()">Add subroutine</button></div>
</section>
<section class="panel-section">
  <div class="section-head"><div class="section-title">Parse imports</div></div>
  <textarea class="fi" id="use-txt" aria-label="Fortran USE statements" style="width:100%" placeholder="USE physics_mod, ONLY: density&#10;USE io_mod&#10;USE constants_mod, ONLY: pi, hbar"></textarea>
  <div class="row" style="margin-top:8px">
    <div class="node-picker">${renderPicker('use-src', 'Attach imports to node')}</div>
    <button class="btn" onclick="parseUse()">Parse</button>
  </div>
  <div id="parse-msg" role="status"></div>
</section>
<section class="panel-section">
  <div class="section-head"><div class="section-title">Import / export</div></div>
  <div class="row">
    <button class="btn" style="flex:1" onclick="document.getElementById('json-import').click()">⇧ Import JSON</button>
    <input id="json-import" type="file" accept="application/json,.json" hidden onchange="importJSONFile(this.files[0]);this.value=''"/>
  </div>
  <div class="row">
    <button class="btn btn-warn" style="flex:1" onclick="exportJSON()">⇩ Export JSON</button>
    <button class="btn btn-warn" style="flex:1" onclick="exportDOT()">⇩ Export DOT</button>
  </div>
  <div class="row">
    <button class="btn" style="flex:1" onclick="document.getElementById('refresh-import').click()">Refresh from JSON</button>
    <input id="refresh-import" type="file" accept="application/json,.json" hidden onchange="importJSONFile(this.files[0],true);this.value=''"/>
  </div>
  <div class="row">
    <button class="btn" style="flex:1" onclick="exportWorkspace()">Back up workspace</button>
    <button class="btn" style="flex:1" onclick="document.getElementById('workspace-import').click()">Restore workspace</button>
    <input id="workspace-import" type="file" accept="application/json,.json" hidden onchange="restoreWorkspace(this.files[0]);this.value=''"/>
  </div>
  <div id="export-msg" role="status"></div>
</section>
<section class="panel-section">
  <div class="section-head"><div class="section-title">Danger zone</div></div>
  <button class="btn btn-danger btn-full" onclick="clearAllCache()">Reset workspace</button>
</section>`;
}

function addModule(){
  const input = document.getElementById('mod-inp');
  const title = input.value.trim();
  if (!title) return;
  const matches = state.customNodes.filter(node => !node.data.origin && sameTitle(node, title));
  if (matches.some(node => node.data.nodeType === 'module')) {
    showMsg('parse-msg', `Module "${title}" already exists.`);
    return;
  }
  const placeholder = matches.find(node => node.data.kind === 'external_module');
  const module = placeholder
    ? { ...placeholder, data: { ...placeholder.data, title, nodeType: 'module', kind: 'module' } }
    : manualNode(title, 'module', 'module');
  const nodes = placeholder ? state.customNodes.map(node => node.id === module.id ? module : node)
    : [...state.customNodes, module];
  applyState({ customNodes: nodes });
}

function addSubroutine(){
  const title = document.getElementById('sub-inp').value.trim();
  if (!title) return;
  const parent = document.getElementById('sub-par').value || null;
  const matches = state.customNodes.filter(node => (node.data.parentId ?? null) === parent && sameTitle(node, title));
  if (matches.some(node => node.data.kind === 'subroutine' || node.data.nodeType === 'subroutine')) {
    showMsg('parse-msg', `A procedure named "${title}" already exists in this scope.`);
    return;
  }
  const placeholder = matches.find(node => node.data.manual && node.data.kind === 'external_symbol');
  const subroutine = placeholder
    ? { ...placeholder, data: { ...placeholder.data, title, nodeType: 'subroutine', kind: 'subroutine' } }
    : manualNode(title, 'subroutine', 'subroutine', parent);
  const nodes = placeholder ? state.customNodes.map(node => node.id === subroutine.id ? subroutine : node)
    : [...state.customNodes, subroutine];
  const edges = [...state.customEdges];
  if (parent) connect(edges, parent, subroutine.id, 'contains', 'contains');
  applyState({ customNodes: nodes, customEdges: edges });
}

function parseUse(){
  const text = document.getElementById('use-txt').value;
  const source = graphIndex.nodes.get(document.getElementById('use-src').value);
  const { uses, skipped } = model.parseUseText(text);
  if (!uses.length) {
    showMsg('parse-msg', skipped ? `Could not read ${skipped} USE statement(s).` : 'No USE statements found.');
    return;
  }
  const nodes = [...state.customNodes];
  const edges = [...state.customEdges];
  let ambiguous = 0;
  for (const use of uses) {
    const matches = nodes.filter(node => ['module', 'external_module'].includes(node.data.kind)
      && sameTitle(node, use.moduleName)
      && (use.nature === 'intrinsic' ? node.data.nature === 'intrinsic' : node.data.nature !== 'intrinsic'));
    const local = matches.filter(node => node.data.origin === source?.data.origin);
    const candidates = local.length ? local : matches;
    if (candidates.length > 1) { ambiguous++; continue; }
    let module = candidates[0];
    if (!module) {
      module = manualNode(use.moduleName, 'external', 'external_module');
      module.data.nature = use.nature;
      nodes.push(module);
    }
    if (!source) continue;
    connect(edges, source.id, module.id, 'uses_module', 'USE');
    for (const { localName, remoteName } of use.symbols) {
      const symbols = nodes.filter(node => node.data.parentId === module.id && sameTitle(node, remoteName));
      if (symbols.length > 1) { ambiguous++; continue; }
      let target = symbols[0];
      if (!target) {
        target = manualNode(remoteName, 'external', 'external_symbol', module.id);
        nodes.push(target);
      }
      const label = localName.toLowerCase() === remoteName.toLowerCase()
        ? remoteName : `${localName} => ${remoteName}`;
      connect(edges, source.id, target.id, 'imports_symbol', `${use.only ? 'ONLY' : 'IMPORT'}: ${label}`);
    }
  }
  const addedNodes = nodes.length - state.customNodes.length;
  const addedEdges = edges.length - state.customEdges.length;
  if (addedNodes || addedEdges) {
    if (!applyState({ customNodes: nodes, customEdges: edges })) return;
  }
  const skippedCount = skipped + ambiguous;
  showMsg('parse-msg', `Added ${addedNodes} node(s) and ${addedEdges} relationship(s).${skippedCount ? ` Skipped ${skippedCount} invalid or ambiguous item(s).` : ''}`, true);
}

function exportJSON() {
  dl(JSON.stringify(model.exportGraph(state), null, 2), 'fortran-deps.json', 'application/json');
  showMsg('export-msg', 'Saved fortran-deps.json', true);
}
function importGraphData(data, refresh = false) {
  const graph = model.readGraph(data);
  const outcome = model.mergeGraph(state, graph, { refresh });
  if (!applyState(outcome.state)) return null;
  fitGraphToViewport();
  return `${refresh ? 'Refreshed' : 'Imported'} graph. Added ${outcome.addedNodes} node(s) and ${outcome.addedEdges} relationship(s), matched ${outcome.matchedNodes} node(s).`
    + (outcome.removedNodes ? ` Removed ${outcome.removedNodes} obsolete node(s).` : '')
    + (outcome.warnings.length ? ` ${outcome.warnings.join(' ')}` : '');
}
function loadSampleGraph() {
  try {
    const graph = JSON.parse(document.getElementById('sample-graph').textContent);
    if (importGraphData(graph)) {
      setTab('browse');
      if (!sidebarCollapsed) document.getElementById('tab-browse').focus();
    }
  } catch (error) {
    showWorkspaceStatus('Could not load the sample graph: ' + error.message);
  }
}
async function importJSONFile(file, refresh = false) {
  if (!file) return;
  try {
    const message = importGraphData(JSON.parse(await file.text()), refresh);
    if (message) showMsg('export-msg', message, true);
  } catch (error) {
    showMsg('export-msg', 'Import failed: ' + error.message);
  }
}
function exportWorkspace() {
  dl(workspace.encode(state), 'fortgraph-workspace.json', 'application/json');
  showMsg('export-msg', 'Saved fortgraph-workspace.json', true);
}
async function restoreWorkspace(file) {
  if (!file) return;
  try {
    const restored = workspace.decode(JSON.parse(await file.text()), model);
    if (state.customNodes.length && !confirm('Replace the current workspace with this backup? You can undo this change.')) return;
    if (applyState(restored)) {
      selectedId = null;
      resetPathSelection();
      clearTrace();
      renderSidebar();
      fitGraphToViewport();
      showMsg('export-msg', 'Workspace restored.', true);
    }
  } catch (error) {
    showMsg('export-msg', 'Restore failed: ' + error.message);
  }
}
function exportDOT() {
  const colors = theme === 'dark'
    ? { module: '#42a5f5', subroutine: '#9575cd', external: '#26a69a', symbol: '#e1a353' }
    : { module: '#ef5350', subroutine: '#f57c4d', external: '#ad4258', symbol: '#9b6a23' };
  dl(model.exportDot(state, colors), 'fortran-deps.dot', 'text/plain');
  showMsg('export-msg', 'Saved fortran-deps.dot', true);
}

function dl(content, filename, mime) {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

FortGraphExportPanel.bind(graphExportDialog, {
  snapshot: () => FortGraphExportLayout.snapshot(cy, {
    selectedId: pathMode ? null : selectedId,
    highlight: pathMode ? pathResult : traceResult,
    state, theme, pathMode,
  }),
  selectionName: id => qualifiedTitle(graphIndex.nodes.get(id)),
  preference, savePreference, download: dl,
});

// ── Browse tab ───────────────────────────────────────────────────────────────
function qualifiedTitle(node) {
  if (graphIndex.titles.has(node.id)) return graphIndex.titles.get(node.id);
  const names = [node.data.title];
  let current = graphIndex.nodes.get(node.data.parentId);
  while (current) {
    names.push(current.data.title);
    current = graphIndex.nodes.get(current.data.parentId);
  }
  const title = names.reverse().join('::');
  graphIndex.titles.set(node.id, title);
  return title;
}

function matchingNodes(nodes, query) {
  if (!query) return nodes;
  const exact = [], prefix = [], partial = [];
  for (const node of nodes) {
    const title = node.data.title.toLowerCase();
    const qualified = qualifiedTitle(node).toLowerCase();
    if (title === query || qualified === query) exact.push(node);
    else if (title.startsWith(query) || qualified.startsWith(query)) prefix.push(node);
    else if (qualified.includes(query) || node.data.origin?.toLowerCase().includes(query)) partial.push(node);
  }
  return exact.concat(prefix, partial);
}

function nodeKindName(node) {
  return ({
    module: 'Module', submodule: 'Submodule', subroutine: 'Subroutine', function: 'Function', program: 'Program',
    module_procedure: 'Module procedure',
    intrinsic_symbol: 'Intrinsic re-export',
    variable: 'Variable', derived_type: 'Derived type', generic: 'Generic interface',
    abstract_interface: 'Abstract interface',
    symbol: 'Symbol', external: 'External', external_module: 'External module', external_submodule: 'External submodule',
    external_module_procedure: 'Module procedure declaration',
    external_symbol: 'Unresolved symbol', external_procedure: 'Unresolved procedure',
    external_procedure_argument: 'Procedure argument',
    external_binding: 'Type-bound call', external_ambiguous: 'Ambiguous procedure',
  })[node.data.kind] ?? node.data.nodeType;
}

function renderBrowseTab() {
  const stats = graphStats();
  return `
<section class="panel-section sticky-search">
  <div class="section-head"><label class="section-title" for="node-search">Browse graph</label></div>
  <input class="fi" id="node-search" type="search" placeholder="Search nodes…" value="${esc(nodeQuery)}"/>
</section>
<section class="panel-section">
  <div class="summary-grid">
    <div class="summary-cell"><div class="summary-label">Visible</div><div class="summary-value">${stats.visible}</div></div>
    <div class="summary-cell"><div class="summary-label">Hidden</div><div class="summary-value">${stats.hidden}</div></div>
  </div>
  <div id="browse-results">${renderBrowseResults()}</div>
</section>
${stats.total ? '<section class="panel-section"><button class="btn btn-danger btn-full" onclick="clearAll()">Clear all nodes</button></section>' : ''}`;
}

function renderBrowseResults() {
  const hidden = new Set(state.hiddenNodeIds);
  const query = nodeQuery.trim().toLowerCase();
  const filtered = matchingNodes(state.customNodes, query);
  browsePage = Math.min(browsePage, Math.max(0, Math.ceil(filtered.length / BROWSE_PAGE_SIZE) - 1));
  const first = browsePage * BROWSE_PAGE_SIZE;
  const last = Math.min(first + BROWSE_PAGE_SIZE, filtered.length);
  const rows = filtered.slice(first, last).map(node => {
    const { id, data } = node;
    const isHidden = hidden.has(id);
    const name = qualifiedTitle(node);
    const inPath = pathMode && (id === pathStart || pathResult?.nodeIds.has(id));
    return `<div class="nli${selectedId === id ? ' sel' : ''}${inPath ? ' in-path' : ''}${isHidden ? ' hidden-row' : ''}">
      <button type="button" class="nli-select" data-node-action="select" data-node-id="${esc(id)}" aria-pressed="${pathMode ? Boolean(inPath) : selectedId === id}" ${pathMode && isHidden ? 'disabled' : ''}>
        <span class="nname">${typeIcon(data.nodeType)} ${esc(name)}</span>
        <span class="ntag" title="${esc(nodeKindName(node))}">${typeInitial(data.nodeType)}</span>
      </button>
      <button type="button" class="hbtn" data-node-action="hide" data-node-id="${esc(id)}" aria-label="${isHidden ? 'Show' : 'Hide'} ${esc(name)}">${isHidden ? '👁' : '⊘'}</button>
    </div>`;
  });
  return `
    <div class="list-head">
      <span class="list-copy" role="status">${filtered.length} ${query ? 'matching ' : ''}node(s)${filtered.length > BROWSE_PAGE_SIZE ? ` · showing ${first + 1}–${last}` : ''}</span>
      ${hidden.size ? '<button class="btn" onclick="showAllNodes()">Show hidden</button>' : ''}
    </div>
    ${rows.length ? `<div class="nlist">${rows.join('')}</div>` : '<div class="empty-state">No matching nodes</div>'}
    ${filtered.length > BROWSE_PAGE_SIZE ? `<div class="list-pager">
      <button type="button" class="btn" data-browse-page="-1" ${first === 0 ? 'disabled' : ''}>Previous 100 nodes</button>
      <button type="button" class="btn" data-browse-page="1" ${last === filtered.length ? 'disabled' : ''}>Next 100 nodes</button>
    </div>` : ''}`;
}

function selectNodeById(id) {
  if (!graphIndex.nodes.has(id)) return;
  if (pathMode) {
    selectPathNode(id);
    return;
  }
  if (traceStart) finishTrace(id);
  else clearTrace();
  selectedId = id;
  const element = cy.getElementById(id);
  if (element.length) {
    const options = { center: { eles: element }, zoom: Math.max(cy.zoom(), 0.9) };
    cy.stop(true);
    if (largeCanvas || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      cy.zoom(options.zoom);
      cy.center(element);
    } else cy.animate(options, { duration: 200 });
  }
  if (isMobileLayout()) {
    activeTab = 'inspect';
    toggleSidebar(true);
  }
  applyHighlight();
  renderSidebar();
}

function toggleHide(id) {
  const hidden = state.hiddenNodeIds;
  const updated = hidden.includes(id) ? hidden.filter(value => value !== id) : [...hidden, id];
  applyState({ hiddenNodeIds: updated });
}
function showAllNodes() { applyState({ hiddenNodeIds: [] }); }
function clearAll() {
  if (!confirm('Clear all nodes and relationships? You can undo this change.')) return;
  const patch = model.cleanReferences([], [], state);
  if (!applyState({ ...patch, quickJumpIds: null, projectDiagnostics: {} })) return;
  selectedId = null;
  resetPathSelection();
  setTab('build');
}

function getDefaultQuickJumpIds(){
  const hidden = new Set(state.hiddenNodeIds);
  return state.customNodes.filter(n=>!hidden.has(n.id)).slice(0,12).map(n=>n.id);
}

function getQuickJumpNodes(){
  const hidden = new Set(state.hiddenNodeIds);
  const ids = Array.isArray(state.quickJumpIds) ? state.quickJumpIds : getDefaultQuickJumpIds();
  return ids
    .map(id => graphIndex.nodes.get(id))
    .filter(n => n && !hidden.has(n.id));
}

function customizeQuickJump(mutator){
  const base = Array.isArray(state.quickJumpIds) ? [...state.quickJumpIds] : getDefaultQuickJumpIds();
  const next = mutator(base.filter((id, idx, arr) => arr.indexOf(id) === idx));
  applyState({quickJumpIds: next}, {sync: false});
}

function addToQuickJump(id){
  customizeQuickJump(ids => ids.includes(id) ? ids : [...ids, id]);
}

function removeFromQuickJump(id){
  customizeQuickJump(ids => ids.filter(x => x !== id));
}

function resetQuickJump(){
  applyState({quickJumpIds: null}, {sync: false});
}

// ── Inspect tab ──────────────────────────────────────────────────────────────
function renderLocations(sites, summary = 'All locations') {
  if (!sites.length) return '';
  const first = `${sites[0].file}:${sites[0].line}`;
  return `<span class="source-location">${esc(first)}${sites.length > 1 ? ` · ${sites.length} source locations` : ''}</span>`
    + (sites.length > 1 ? `<details class="source-location"><summary>${summary}</summary>${sites.map(site =>
      `<span class="source-location">${esc(site.file)}:${site.line}</span>`).join('')}</details>` : '');
}

function renderRelation(edge, otherId) {
  const other = graphIndex.nodes.get(otherId);
  if (!other) return '';
  return `<div class="relation-item">
    <div>
      <button type="button" class="relation-node" data-node-action="select" data-node-id="${esc(other.id)}">
        ${typeIcon(other.data.nodeType)} ${esc(qualifiedTitle(other))}
      </button>
      ${renderLocations(edge.sites ?? [])}
    </div>
    <span class="relation-label">${esc(edge.label || edge.kind)}</span>
  </div>`;
}

const RELATION_PAGE_SIZE = 50;
let relationNodeId = null;
const relationPages = { incoming: 0, outgoing: 0 };

function renderRelationPage(id, direction) {
  const edges = graphIndex[direction].get(id) || [];
  const first = Math.min(relationPages[direction] * RELATION_PAGE_SIZE,
    Math.max(0, Math.floor((edges.length - 1) / RELATION_PAGE_SIZE) * RELATION_PAGE_SIZE));
  const last = Math.min(first + RELATION_PAGE_SIZE, edges.length);
  const key = direction === 'incoming' ? 'source' : 'target';
  return `<div class="relation-list">${edges.slice(first, last).map(edge => renderRelation(edge, edge[key])).join('')}</div>
    ${edges.length > RELATION_PAGE_SIZE ? `<div class="list-pager">
      <span role="status">${first + 1}–${last} of ${edges.length}</span>
      <button type="button" class="btn" data-rel-page="-1" aria-label="Previous ${direction} relationships" ${first === 0 ? 'disabled' : ''}>Previous</button>
      <button type="button" class="btn" data-rel-page="1" aria-label="Next ${direction} relationships" ${last === edges.length ? 'disabled' : ''}>Next</button>
    </div>` : ''}`;
}

function renderRelations(id, direction, count) {
  if (!count) return '';
  return `<div class="dblock"><p class="dlbl">${direction === 'incoming' ? 'Incoming' : 'Outgoing'}</p>
    <div data-relation-direction="${direction}">${renderRelationPage(id, direction)}</div>
  </div>`;
}

function renderInspectTab() {
  if (selectedId !== relationNodeId) {
    relationNodeId = selectedId;
    relationPages.incoming = relationPages.outgoing = 0;
  }
  const node = graphIndex.nodes.get(selectedId);
  const diagnostics = Object.values(state.projectDiagnostics).flat();
  const analysisKinds = [['all', 'All dependencies'], ['calls', 'Calls'], ['modules', 'Module dependencies']];
  const quickJump = getQuickJumpNodes();
  const customJump = Array.isArray(state.quickJumpIds);
  let html = '';
  if (pathMode) {
    const start = graphIndex.nodes.get(pathStart);
    html += `<section class="panel-section">
      <div class="path-banner">Pathfinder${start ? ` · Start: ${esc(qualifiedTitle(start))}` : ''}</div>
      <div class="row">
        <button class="btn" onclick="clearPath()">Clear selection</button>
        <button class="btn" onclick="togglePathMode()">Exit Pathfinder</button>
      </div>
    </section>`;
  }
  if (!node) {
    html += '<section class="panel-section"><div class="empty-state">Select a node to inspect its relationships.</div></section>';
  } else {
    const { id, data } = node;
    const escapedId = esc(id);
    const nodeNote = Object.hasOwn(state.perNode, id) ? state.perNode[id] : '';
    const parent = graphIndex.nodes.get(data.parentId);
    const hidden = state.hiddenNodeIds.includes(id);
    const outgoing = graphIndex.outgoing.get(id) || [];
    const incoming = graphIndex.incoming.get(id) || [];
    const inQuickJump = customJump ? state.quickJumpIds.includes(id) : quickJump.some(item => item.id === id);
    html += `<section class="panel-section">
      <div class="dcard">
        <span class="dbadge">${esc(nodeKindName(node))}</span>
        <h3 class="dtitle">${typeIcon(data.nodeType)} ${esc(qualifiedTitle(node))}</h3>
        ${renderLocations(data.definitionSites?.length ? data.definitionSites : data.site ? [data.site] : [], 'All definitions')}
        ${data.declarationSites?.length ? `<div class="source-location">Declared in
          ${renderLocations(data.declarationSites, 'All declarations')}</div>` : ''}
        <div class="detail-meta">
          <div class="detail-stat"><div class="detail-stat-label">Outgoing</div><div class="detail-stat-value">${outgoing.length}</div></div>
          <div class="detail-stat"><div class="detail-stat-label">Incoming</div><div class="detail-stat-value">${incoming.length}</div></div>
          <div class="detail-stat"><div class="detail-stat-label">Parent</div><div class="detail-stat-value">${parent
            ? `<button type="button" class="relation-node" data-node-action="select" data-node-id="${esc(parent.id)}">${esc(parent.data.title)}</button>`
            : '—'}</div></div>
        </div>
        ${renderRelations(id, 'outgoing', outgoing.length)}
        ${renderRelations(id, 'incoming', incoming.length)}
        <div class="dacts">
          <button class="btn" data-node-action="select" data-node-id="${escapedId}" ${hidden ? 'disabled' : ''}>Focus</button>
          <button class="btn" data-node-action="rename" data-node-id="${escapedId}">Rename</button>
          <button class="btn" data-node-action="${inQuickJump ? 'remove-jump' : 'add-jump'}" data-node-id="${escapedId}">${inQuickJump ? 'Remove from' : 'Add to'} Quick Jump</button>
          <button class="btn" data-node-action="hide" data-node-id="${escapedId}">${hidden ? 'Show' : 'Hide'}</button>
          <button class="btn btn-danger" data-node-action="delete" data-node-id="${escapedId}">Delete</button>
        </div>
      </div>
    </section>
    <section class="panel-section">
      <div class="section-head"><div class="section-title">Explore dependencies</div></div>
      <label class="lbl" for="trace-group">Relationships</label>
      <select class="fi" id="trace-group" onchange="traceGroup=this.value;clearTrace();applyHighlight();renderSidebar()">
        ${analysisKinds.map(([value, title]) => `<option value="${value}" ${value === traceGroup ? 'selected' : ''}>${title}</option>`).join('')}
      </select>
      <div class="dacts">
        <button class="btn" onclick="analyzeDependencies('dependencies')">Dependencies</button>
        <button class="btn" onclick="analyzeDependencies('dependents')">Dependents</button>
        <button class="btn" onclick="analyzeDependencies('path')">Find path</button>
        <button class="btn" onclick="analyzeDependencies('cycle')">Find cycle</button>
      </div>
      <p role="status">${esc(traceMessage)}</p>
    </section>
    <section class="panel-section">
      <label class="lbl" for="nn">Note for this node</label>
      <textarea class="fi" id="nn" data-note-id="${escapedId}" placeholder="Short note…">${esc(nodeNote)}</textarea>
    </section>`;
  }

  if (quickJump.length || customJump) {
    html += `<section class="panel-section">
      <div class="section-head">
        <div class="section-title">Quick Jump</div>
        ${customJump ? '<button class="btn" onclick="resetQuickJump()">Reset</button>' : ''}
      </div>
      <div class="quick-grid">${quickJump.map(node => `<button class="btn" data-node-action="select" data-node-id="${esc(node.id)}">
        ${typeIcon(node.data.nodeType)} ${esc(qualifiedTitle(node))}
      </button>`).join('')}</div>
    </section>`;
  }

  html += `<section class="panel-section">
    <label class="lbl" for="gn">Workspace notes</label>
    <textarea class="fi" id="gn" placeholder="General codebase notes…">${esc(state.global)}</textarea>
  </section>`;

  if (diagnostics.length) {
    html += `<section class="panel-section"><details><summary>Analysis notices (${diagnostics.length})</summary>
      <ul class="diagnostics-list">${diagnostics.slice(0, 50).map(note =>
        `<li>${esc(note.file)}:${note.line} · ${esc(note.message)}</li>`).join('')}</ul>
      ${diagnostics.length > 50 ? '<p>Showing the first 50 notices. Export JSON for the complete list.</p>' : ''}
    </details></section>`;
  }
  return html;
}

function renameNode(id) {
  const node = graphIndex.nodes.get(id);
  if (!node) return;
  const title = prompt('Rename:', node.data.title)?.trim();
  if (!title || title === node.data.title) return;
  applyState({ customNodes: state.customNodes.map(current => current.id === id
    ? { ...current, data: { ...current.data, title, customTitle: true } } : current) });
}

function deleteNode(id) {
  const nodes = state.customNodes.filter(node => node.id !== id);
  applyState(model.cleanReferences(nodes, state.customEdges, state));
}

function editNote(input) {
  const id = input.dataset.noteId;
  const patch = id ? { perNode: { ...state.perNode, [id]: input.value } } : { global: input.value };
  if (!applyState(patch, { render: false, sync: false })) {
    input.value = id ? state.perNode[id] ?? '' : state.global;
  }
}

function toggleFocusMode() {
  if (!applyState({ focusMode: !state.focusMode }, { record: false, sync: false })) return;
  toggleSidebarCollapsed(state.focusMode);
}

function togglePerformanceMode() {
  if (!applyState({ performanceMode: !state.performanceMode }, { record: false, render: false, sync: false })) return;
  if (!largeCanvas) cy.style(buildCyStyle());
  renderAppChrome();
}

function formatZoom(level) {
  return level.toFixed(level < 0.01 ? 4 : level < 0.1 ? 3 : 2);
}

function setZoomLevel(v) {
  if (!cy) return;
  const level = Math.max(cy.minZoom(), Math.min(cy.maxZoom(), v));
  cy.zoom({
    level,
    renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 }
  });
  const out = document.getElementById('zoom-value');
  const slider = document.getElementById('zoom-slider');
  if (slider) {
    slider.value = String(zoomToSlider(level));
    slider.setAttribute('aria-valuetext', formatZoom(level) + '×');
  }
  if (out) out.textContent = formatZoom(level) + '×';
}

function syncZoomUi() {
  if (!cy) return;
  const level = cy.zoom();
  const slider = document.getElementById('zoom-slider');
  const out = document.getElementById('zoom-value');
  if (slider) {
    slider.value = String(zoomToSlider(level));
    slider.setAttribute('aria-valuetext', formatZoom(level) + '×');
  }
  if (out) out.textContent = formatZoom(level) + '×';
}

// ── Toolbar ───────────────────────────────────────────────────────────────────
function renderToolbar(){
  const tb=document.getElementById('toolbar');
  tb.innerHTML=`
<button class="sidebar-toggle-inline" id="sidebar-toggle" type="button" onclick="toggleSidebarCollapsed()" aria-label="${sidebarCollapsed ? 'Expand inspector' : 'Collapse inspector'}">${sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}</button>
<div class="collapsed-hint">Expand sidebar for Build/Browse/Inspect options.</div>
<div class="rail-panel">
  <div class="rail-title">Layout</div>
  <div class="toolbar-grid">
    <button class="lbtn" onclick="runLayout('dagre-lr')">Dagre LR</button>
    <button class="lbtn" onclick="runLayout('dagre-tb')">Dagre TB</button>
    <button class="lbtn" onclick="runLayout('cose')">Force</button>
    <button class="lbtn" onclick="runLayout('breadth')">Breadth</button>
    <button class="lbtn" onclick="runLayout('circle')">Circle</button>
    <button class="lbtn" onclick="runLayout('concentric')">Concentric</button>
  </div>
  <div class="toolbar-grid" style="margin-top:6px">
    <button class="lbtn" onclick="runLayout('grid')">Grid</button>
    <button class="lbtn" onclick="fitGraphToViewport()">Fit view</button>
  </div>
</div>
`;
}

function previewTextScale(value) {
  document.getElementById('text-scale-value').textContent = value.toFixed(1) + '×';
}
function setTextScale(value) {
  const textScale = Math.round(value * 10) / 10;
  if (!applyState({ textScale }, { record: false, render: false, sync: false })) {
    document.getElementById('text-scale-slider').value = state.textScale;
    return;
  }
  cy.style(buildCyStyle());
  syncGraph();
  document.getElementById('text-scale-value').textContent = textScale.toFixed(1) + '×';
}

// ── Helpers ───────────────────────────────────────────────────────────────────
function esc(s){return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');}
function showMsg(id,text,ok=false){const el=document.getElementById(id);if(el)el.innerHTML=`<div class="msg${ok?' ok':''}">${esc(text)}</div>`;}

// ── Boot ──────────────────────────────────────────────────────────────────────
sidebarOpen = !isMobileLayout();
sidebarCollapsed = Boolean(state.focusMode) && !isMobileLayout();
applySidebarWidth();
initSidebarResize();
bindSidebar();
showWorkspaceStatus('');
applyTheme(theme);
toggleSidebar(false);
applySidebarCollapsed();
setTimeout(()=>fitGraphToViewport(),200);
document.getElementById('load-sample').addEventListener('click', event => {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  event.preventDefault();
  loadSampleGraph();
});
const launchOptions = new URLSearchParams(location.search);
if (launchOptions.has('scan')) sourceScanDialog.showModal();
else if (launchOptions.has('sample')) loadSampleGraph();
