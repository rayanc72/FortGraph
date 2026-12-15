'use strict';

const FortGraphExportLayout = (() => {
  function snapshot(cy, { selectedId, highlight, pathMode, state, theme }) {
    // Copy only what's drawn. Layout and clipping must never move the live graph.
    const gradients = new Map();
    const nodes = cy.nodes().map(node => {
      const { nodeType, nodeColor, label, fontSize } = node.data();
      if (!gradients.has(nodeType) && node.style('background-fill') === 'linear-gradient') {
        gradients.set(nodeType, node.numericStyle('background-gradient-stop-colors'));
      }
      return {
        id: node.id(), type: nodeType, color: nodeColor, lines: label.split('\n'), fontSize,
        ...node.position(), width: node.outerWidth(), height: node.outerHeight(),
        focused: node.hasClass('sel') || node.hasClass('in-path'),
        neighbor: node.hasClass('nbr'), dim: node.hasClass('dim'),
      };
    });
    const edges = cy.edges().map(edge => ({
      ...edge.data(), path: edge.hasClass('path-edge'),
      focused: edge.hasClass('sel-edge'), dim: edge.hasClass('dim'),
    }));
    const ids = new Set(nodes.map(node => node.id));
    const selected = ids.has(selectedId) ? selectedId : null;
    const owners = selected && FortGraphModel.owningModules(state.customNodes);
    const owner = owners?.get(selected);
    const areas = { all: { nodes, edges }, view: { nodes, edges } };

    function include(area, nodeIds, edgeIds) {
      const subset = nodes.filter(node => nodeIds.has(node.id));
      if (!subset.length) return;
      const links = edges.filter(edge => edgeIds ? edgeIds.has(edge.id)
        : nodeIds.has(edge.source) && nodeIds.has(edge.target));
      areas[area] = { nodes: subset, edges: links };
    }
    if (selected) {
      include('selected', new Set([selected]));
      const members = [];
      if (ids.has(owner)) {
        for (const node of nodes) {
          if (node.id !== owner && owners.get(node.id) === owner) members.push(node.id);
        }
        include('module', new Set([owner, ...members]));
      }
      for (const area of ['dependencies', 'callers']) {
        const options = area === 'callers' ? { direction: 'in', group: 'calls' } : {};
        if (selected === owner) options.members = members;
        const result = FortGraphModel.dependencyQuery(edges, selected, options);
        if (!result.edgeIds.size) continue;
        if (selected === owner) {
          for (const edge of areas.module.edges) {
            if (edge.kind === 'contains') result.edgeIds.add(edge.id);
          }
        }
        include(area, result.nodeIds, result.edgeIds);
      }
    }
    if (highlight?.found) {
      const highlighted = edges.filter(edge => highlight.edgeIds.has(edge.id));
      const members = new Set(highlight.nodeIds);
      for (const edge of highlighted) {
        members.add(edge.source);
        members.add(edge.target);
      }
      if (highlighted.length) include('path', members, highlight.edgeIds);
    }
    return {
      areas, theme, gradients, pathMode, minimal: state.performanceMode, selected, owner,
      view: { ...cy.extent(), zoom: cy.zoom() },
      edgeSize: Math.max(10, Math.round(11 * state.textScale)),
    };
  }

  function arrange(nodes, edges) {
    // Dense projects use the same grid fallback as the viewer's grouped layout.
    if (nodes.length > 250 || edges.length > 800 || typeof dagre === 'undefined') {
      const columns = Math.ceil(Math.sqrt(nodes.length));
      const cellWidth = nodes.reduce((max, n) => Math.max(max, n.width), 0) + 100;
      const cellHeight = nodes.reduce((max, n) => Math.max(max, n.height), 0) + 80;
      nodes.forEach((node, i) => {
        node.x = (i % columns) * cellWidth;
        node.y = Math.floor(i / columns) * cellHeight;
      });
      return;
    }
    const graph = new dagre.graphlib.Graph({ multigraph: true });
    graph.setGraph({ rankdir: 'LR', ranksep: 88, nodesep: 68, edgesep: 34 });
    nodes.forEach((node, i) => {
      node.key = String(i);
      graph.setNode(node.key, node);
    });
    edges.forEach((edge, i) => graph.setEdge(edge.from.key, edge.to.key, {
      width: edge.labelWidth, height: edge.labelHeight, labelpos: 'c',
    }, String(i)));
    dagre.layout(graph);
    edges.forEach((edge, i) => {
      const routed = graph.edge(edge.from.key, edge.to.key, String(i));
      edge.points = routed.points;
      if (edge.label) edge.anchor = { x: routed.x, y: routed.y };
    });
  }

  function midpoint(a, b) {
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  }

  function port(node, point) {
    const dx = point.x - node.x;
    const dy = point.y - node.y;
    const ratio = 0.5 / Math.max(Math.abs(dx) / node.width, Math.abs(dy) / node.height, 0.001);
    return { x: node.x + dx * ratio, y: node.y + dy * ratio };
  }

  function routeEdges(edges, curved) {
    const groups = new Map();
    for (const edge of edges) {
      if (edge.points) continue;
      const key = JSON.stringify([edge.source, edge.target].sort());
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(edge);
    }
    for (const group of groups.values()) {
      group.forEach((edge, index) => {
        const { from, to } = edge;
        const dx = to.x - from.x;
        const dy = to.y - from.y;
        const distance = Math.hypot(dx, dy);
        if (distance < 1) {
          const top = from.y - from.height / 2;
          const y = top - 48 - index * 32;
          edge.points = [{ x: from.x - 24, y: top }, { x: from.x - 40, y },
            { x: from.x + 40, y }, { x: from.x + 24, y: top }];
          return;
        }
        const lane = index - (group.length - 1) / 2;
        const offset = group.length > 1 ? lane * 44 * (edge.source < edge.target ? 1 : -1)
          : curved ? Math.min(32, distance * 0.07) : 0;
        const center = midpoint(from, to);
        center.x -= dy / distance * offset;
        center.y += dx / distance * offset;
        const start = port(from, center);
        const end = port(to, center);
        edge.points = offset ? [start, center, end] : [start, end];
      });
    }
    for (const edge of edges) {
      const points = edge.points;
      const middle = Math.floor(points.length / 2);
      edge.anchor ??= points.length % 2 ? points[middle] : midpoint(points[middle - 1], points[middle]);
    }
  }

  function box(item) {
    return {
      x1: item.x - item.width / 2, x2: item.x + item.width / 2,
      y1: item.y - item.height / 2, y2: item.y + item.height / 2,
    };
  }

  function overlaps(a, b, gap = 0) {
    return a.x1 < b.x2 + gap && a.x2 > b.x1 - gap && a.y1 < b.y2 + gap && a.y2 > b.y1 - gap;
  }

  function placeLabels(nodes, edges) {
    const occupied = nodes.map(box);
    for (const edge of edges) {
      if (!edge.label) continue;
      const { x, y } = edge.anchor;
      const width = edge.labelWidth;
      const height = edge.labelHeight;
      // Search along each axis, nearest first. Jump past the blocking bounds.
      const directions = [[0, -1], [0, 1], [-1, 0], [1, 0]];
      let nearest = Infinity;
      for (const [dx, dy] of directions) {
        const label = { x, y, width, height };
        let distance = 0;
        while (distance < nearest) {
          const bounds = box(label);
          const hit = occupied.find(other => overlaps(bounds, other, 4));
          if (!hit) {
            edge.labelBox = label;
            nearest = distance;
            break;
          }
          if (dx) label.x = (dx < 0 ? hit.x1 : hit.x2) + dx * (width / 2 + 6);
          if (dy) label.y = (dy < 0 ? hit.y1 : hit.y2) + dy * (height / 2 + 6);
          distance = Math.abs(label.x - x) + Math.abs(label.y - y);
        }
      }
      occupied.push(box(edge.labelBox));
    }
  }

  function boundsOf(items) {
    const result = { x1: Infinity, y1: Infinity, x2: -Infinity, y2: -Infinity };
    for (const item of items) {
      result.x1 = Math.min(result.x1, item.x1);
      result.y1 = Math.min(result.y1, item.y1);
      result.x2 = Math.max(result.x2, item.x2);
      result.y2 = Math.max(result.y2, item.y2);
    }
    return result;
  }

  function layout(snapshot, options, measure) {
    const view = options.area === 'view' ? snapshot.view : null;
    const subset = snapshot.areas[options.area];
    const compact = snapshot.minimal || subset.nodes.length >= 1500 || subset.edges.length >= 4000;
    const full = options.area === 'all' || view;
    let nodes = subset.nodes.map(node => ({
      ...node, dim: full && node.dim, focused: full || options.area === 'path'
        ? node.focused : node.id === snapshot.selected,
    }));
    const byId = new Map(nodes.map(node => [node.id, node]));
    let edges = subset.edges.map(edge => {
      const label = compact ? '' : edge.label;
      return {
        ...edge, label, dim: full && edge.dim, path: (full || options.area === 'path') && edge.path,
        from: byId.get(edge.source), to: byId.get(edge.target),
        labelWidth: label ? Math.ceil(measure(label, snapshot.edgeSize)) + 12 : 0,
        labelHeight: label ? snapshot.edgeSize + 8 : 0,
      };
    });
    if (!view && options.optimize && nodes.length > 1) arrange(nodes, edges);
    routeEdges(edges, options.curved);
    if (!compact) placeLabels(nodes, edges);
    for (const edge of edges) {
      const parts = edge.points.map(p => ({ x1: p.x, x2: p.x, y1: p.y, y2: p.y }));
      if (edge.labelBox) parts.push(box(edge.labelBox));
      edge.bounds = boundsOf(parts);
    }
    if (view) {
      nodes = nodes.filter(node => overlaps(box(node), view));
      edges = edges.filter(edge => overlaps(edge.bounds, view, 2));
      if (!nodes.length && !edges.length) throw new Error('Pan to the graph or choose a different export area.');
    }
    const bounds = view || boundsOf(nodes.map(box).concat(edges.map(e => e.bounds)));
    const zoom = view ? view.zoom : 1;
    const width = Math.ceil((bounds.x2 - bounds.x1) * zoom);
    const height = Math.ceil((bounds.y2 - bounds.y1) * zoom);
    return { nodes, edges, bounds, width, height, zoom, compact, view };
  }

  return { snapshot, layout };
})();

if (typeof module !== 'undefined') module.exports = FortGraphExportLayout;
