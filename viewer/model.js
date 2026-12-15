'use strict';

const FortGraphModel = (() => {
  const nodeTypes = new Set(['module', 'subroutine', 'symbol', 'external']);
  const edgeKinds = new Set(['contains', 'submodule_of', 'uses_module', 'imports_symbol',
    'calls', 'inferred_call', 'generic_specific', 'link']);
  const normalize = value => value.trim().toLowerCase();
  const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const validString = value => typeof value === 'string' && value.trim().length > 0;
  const validPosition = value => isObject(value) && Number.isFinite(value.x) && Number.isFinite(value.y);
  const validSite = value => isObject(value) && validString(value.file)
    && Number.isInteger(value.line) && value.line > 0;

  function legacyKind(label, type) {
    if (/^contains$/i.test(label) || /^in$/i.test(label)) return 'contains';
    if (/^use$/i.test(label)) return 'uses_module';
    if (/^(only|import):/i.test(label)) return 'imports_symbol';
    if (/^call\s/i.test(label)) return 'calls';
    if (/^func\s/i.test(label)) return 'inferred_call';
    return type === 'contains' ? 'contains' : 'link';
  }

  function parseUseText(text) {
    const uses = [];
    const name = '[a-z][a-z0-9_]*';
    const statement = new RegExp('^use\\b\\s*(?:,\\s*(intrinsic|non_intrinsic)\\s*::\\s*|::\\s*)?'
      + '(' + name + ')(?:\\s*,\\s*(.*))?$', 'i');
    const symbol = new RegExp('^(?:' + name + '|(?:operator|assignment|read|write)\\s*\\([^()]+\\))$', 'i');
    let pending = '';
    let skipped = 0;

    function parseLine(line) {
      const match = statement.exec(line.trim());
      if (!match) { skipped++; return; }
      const clause = match[3] || '';
      const only = /^only\s*:\s*/i.exec(clause);
      const aliases = clause.slice(only?.[0].length ?? 0);
      const symbols = [];
      for (const item of aliases.split(/,(?![^()]*\))/).filter(item => item.trim())) {
        const [localName, remoteName = localName, extra] = item.split('=>').map(value => value.trim());
        if (extra !== undefined || (!only && !item.includes('=>'))
          || !symbol.test(localName) || !symbol.test(remoteName)) {
          skipped++;
          return;
        }
        symbols.push({ localName, remoteName });
      }
      uses.push({ moduleName: match[2], nature: match[1]?.toLowerCase() ?? '', only: Boolean(only), symbols });
    }

    for (const raw of text.split(/\r?\n/)) {
      const line = raw.replace(/!.*$/, '').trim();
      if (!line) continue;
      if (pending) pending += line.startsWith('&') ? line.slice(1) : ' ' + line;
      else if (/^use\b/i.test(line)) pending = line;
      else continue;
      if (pending.endsWith('&')) pending = pending.slice(0, -1);
      else {
        for (const part of pending.split(';')) if (/^\s*use\b/i.test(part)) parseLine(part);
        pending = '';
      }
    }
    if (pending) skipped++;
    return { uses, skipped };
  }

  function edgeKey(edge) {
    const detail = ['imports_symbol', 'link'].includes(edge.kind) ? normalize(edge.label) : '';
    return JSON.stringify([edge.source, edge.target, edge.kind, detail]);
  }

  function readGraph(document) {
    if (!isObject(document) || !Array.isArray(document.nodes) || !Array.isArray(document.edges)) {
      throw new Error('Expected a JSON object with nodes and edges arrays.');
    }
    const version = document.version ?? 2;
    if (![2, 3, '2', '3'].includes(version)) throw new Error('Unsupported graph format version.');
    const legacy = Number(version) === 2;
    if (document.projectId != null && !validString(document.projectId)) {
      throw new Error('Project ID must be a non-empty string.');
    }

    const ids = new Set();
    const namedModules = new Map();
    const warnings = [];
    const nodes = document.nodes.map((node, index) => {
      if (!isObject(node)) throw new Error(`Node ${index + 1} must be an object.`);
      const title = node.title ?? node.data?.title;
      const type = legacy ? node.data?.nodeType ?? node.nodeType ?? node.type : node.type;
      const id = node.id ?? (legacy ? `legacy-node-${index + 1}` : null);
      const kind = node.kind ?? (legacy ? type : null);
      if (!validString(id) || !validString(title) || !nodeTypes.has(type) || !validString(kind)) {
        throw new Error(`Node ${index + 1} requires an ID, title, and valid type.`);
      }
      if (ids.has(id)) throw new Error(`Duplicate node ID "${id}".`);
      ids.add(id);
      if (type === 'module') {
        const name = normalize(title);
        if (!namedModules.has(name)) namedModules.set(name, []);
        namedModules.get(name).push(id);
      }
      const { position, site, definitionSites, declarationSites, identity, nature,
        parentId = node.data?.parentId, parentName = node.data?.parentName } = node;
      if (position != null && !validPosition(position)) throw new Error(`Node "${title}" has an invalid position.`);
      if (site != null && !validSite(site)) throw new Error(`Node "${title}" has an invalid source location.`);
      if (definitionSites != null && (!Array.isArray(definitionSites) || definitionSites.some(location => !validSite(location)))) {
        throw new Error(`Node "${title}" has an invalid definition location.`);
      }
      if (declarationSites != null && (!Array.isArray(declarationSites) || declarationSites.some(location => !validSite(location)))) {
        throw new Error(`Node "${title}" has an invalid declaration location.`);
      }
      if (identity != null && !validString(identity)) throw new Error(`Node "${title}" has an invalid identity.`);
      if (parentId != null && !validString(parentId)) throw new Error(`Node "${title}" has an invalid parent ID.`);
      if (parentName != null && typeof parentName !== 'string') throw new Error(`Node "${title}" has an invalid parent name.`);
      if (nature != null && !['', 'intrinsic', 'non_intrinsic'].includes(nature)) throw new Error(`Invalid module nature for "${title}".`);
      return { id, title: title.trim(), type, kind, identity, position, site, definitionSites, declarationSites,
        parentId, parentName, nature };
    });

    const byId = new Map(nodes.map(node => [node.id, node]));
    for (const node of nodes) {
      if (legacy && (!node.parentId || !byId.has(node.parentId)) && node.parentName) {
        const candidates = namedModules.get(normalize(node.parentName)) || [];
        if (candidates.length === 1) node.parentId = candidates[0];
      }
      if (node.parentId && !byId.has(node.parentId)) {
        if (!legacy) throw new Error(`Node "${node.title}" refers to a missing parent.`);
        warnings.push(`Skipped a missing parent for "${node.title}".`);
        node.parentId = null;
      }
    }

    const ready = new Set();
    const identities = new Set();
    for (const node of nodes) {
      const lineage = new Set();
      let current = node;
      while (current && !ready.has(current.id)) {
        if (lineage.has(current.id)) throw new Error('The graph contains a cycle in its parent links.');
        lineage.add(current.id);
        current = byId.get(current.parentId);
      }
      for (const id of lineage) ready.add(id);

      if (!legacy) {
        node.identity ??= node.id;
        if (identities.has(node.identity)) throw new Error(`Duplicate node identity "${node.identity}".`);
        identities.add(node.identity);
      }
    }

    const edgeIds = new Set();
    const relationships = new Set();
    const edges = [];
    document.edges.forEach((edge, index) => {
      if (!isObject(edge) || !byId.has(edge.source) || !byId.has(edge.target)) {
        throw new Error(`Edge ${index + 1} refers to a missing node.`);
      }
      const label = edge.label ?? '';
      const id = edge.id ?? (legacy ? `import-edge-${index + 1}` : null);
      if (!validString(id) || typeof label !== 'string') throw new Error(`Invalid edge ${index + 1}.`);
      if (edgeIds.has(id) || (!legacy && ids.has(id))) throw new Error(`Conflicting edge ID "${id}".`);
      edgeIds.add(id);
      const kind = legacy ? legacyKind(label, edge.type ?? (edge.data?.isDashed ? 'use' : 'contains')) : edge.kind;
      if (!edgeKinds.has(kind)) throw new Error(`Edge ${index + 1} has an invalid relationship kind.`);
      const sites = edge.sites ?? [];
      if (!Array.isArray(sites) || sites.some(site => !validSite(site))) {
        throw new Error(`Edge ${index + 1} has an invalid source location.`);
      }
      const reverse = legacy && normalize(label) === 'in';
      const row = {
        id, kind, label: reverse ? 'contains' : label, sites,
        source: reverse ? edge.target : edge.source,
        target: reverse ? edge.source : edge.target,
      };
      const key = edgeKey(row);
      if (!relationships.has(key)) edges.push(row);
      relationships.add(key);
    });
    if (legacy) {
      // v2 ONLY edges sometimes targeted a procedure without a separate USE edge.
      const owners = groupBy(edges.filter(edge => edge.kind === 'contains'
        && byId.get(edge.source).type === 'module'), edge => edge.target);
      for (const edge of edges.slice()) {
        if (edge.kind !== 'imports_symbol') continue;
        const target = byId.get(edge.target);
        const candidates = owners.get(target.id) ?? [];
        const declared = byId.get(target.parentId);
        const module = target.type === 'module' ? target.id
          : declared?.type === 'module' ? declared.id
            : candidates.length === 1 ? candidates[0].source : null;
        if (!module) continue;
        const use = { source: edge.source, target: module, kind: 'uses_module', label: 'USE', sites: [] };
        const key = edgeKey(use);
        if (relationships.has(key)) continue;
        let id = `${edge.id}-module`;
        for (let suffix = 1; edgeIds.has(id) || ids.has(id); suffix++) id = `${edge.id}-module-${suffix}`;
        edgeIds.add(id);
        edges.push({ ...use, id });
        relationships.add(key);
      }
    }

    const diagnostics = document.diagnostics ?? [];
    if (!Array.isArray(diagnostics) || diagnostics.some(note => !validSite(note)
      || !validString(note.code) || !validString(note.message))) {
      throw new Error('The graph contains invalid analysis notices.');
    }
    return { nodes, edges, projectId: document.projectId?.trim(), legacy, diagnostics, warnings };
  }

  function availableId(preferred, used, prefix) {
    // Internal renderer IDs also serve as keys in browser storage.
    const safe = /^[\w:/.-]+$/.test(preferred) && !(preferred in Object.prototype);
    const base = safe ? preferred : prefix;
    let id = base;
    for (let suffix = 1; used.has(id); suffix++) id = `${base}-${suffix}`;
    used.add(id);
    return id;
  }

  function groupBy(items, keyFor) {
    const groups = new Map();
    for (const item of items) {
      const key = keyFor(item);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    }
    return groups;
  }

  function scopeNames(nodes, nameOf, parentOf) {
    const byId = new Map(nodes.map(node => [node.id, node]));
    const names = new Map();
    for (const node of nodes) {
      const path = [];
      const seen = new Set();
      let current = node;
      while (current && !names.has(current.id) && !seen.has(current.id)) {
        path.push(current);
        seen.add(current.id);
        current = byId.get(parentOf(current));
      }
      let name = current ? names.get(current.id) ?? '' : '';
      for (const scope of path.reverse()) {
        name += '/' + normalize(nameOf(scope));
        names.set(scope.id, name);
      }
    }
    return names;
  }

  function mergeGraph(state, graph, { refresh = false } = {}) {
    const origin = graph.projectId ? `project:${graph.projectId}` : 'default';
    const byId = new Map(state.customNodes.map(node => [node.id, node]));
    const used = new Set([...byId.keys(), ...state.customEdges.map(edge => edge.id)]);
    const originalEdges = new Map(state.customEdges.map(edge => [edgeKey(edge), edge]));
    const currentScope = scopeNames(state.customNodes, node => node.data.sourceTitle ?? node.data.title,
      node => node.data.parentId);
    const inputScope = scopeNames(graph.nodes, node => node.title, node => node.parentId);
    const eligible = state.customNodes.filter(node => node.data.origin === origin
      || (node.data.origin == null && !node.data.manual));
    const byIdentity = new Map(eligible.filter(node => node.data.identity)
      .map(node => [node.data.identity, node]));
    const byScope = groupBy(eligible, node => currentScope.get(node.id));
    const incomingIdentities = new Set(graph.nodes.map(node => node.identity).filter(Boolean));
    const remap = new Map();
    const matched = new Set();
    const warnings = [...graph.warnings];
    let addedNodes = 0;
    let closestX = Infinity;
    let furthestX = -Infinity;
    let rightmostX = -Infinity;

    for (const [index, input] of graph.nodes.entries()) {
      const exact = !graph.legacy && byIdentity.get(input.identity);
      const alternatives = (byScope.get(inputScope.get(input.id)) || []).filter(node =>
        !matched.has(node.id)
        && !incomingIdentities.has(node.data.identity)
        && (graph.legacy || !node.data.identity || node.data.legacy
          || (node.data.kind === 'external_module' && node.data.nature !== 'intrinsic' && input.kind === 'module')
          || (node.data.kind === 'external_symbol' && input.type !== 'external'))
        && (node.data.nodeType === input.type
          || (node.data.nodeType === 'external' && input.type !== 'external')));
      const match = exact || (alternatives.length === 1 ? alternatives[0] : null);
      if (!match && alternatives.length > 1) {
        warnings.push(`Kept "${input.title}" separate because its existing scope match was ambiguous.`);
      }
      const id = match?.id ?? availableId(input.id, used, `import-node-${index + 1}`);
      remap.set(input.id, id);
      if (match) matched.add(id);
      else {
        addedNodes++;
        if (input.position) {
          closestX = Math.min(closestX, input.position.x);
          furthestX = Math.max(furthestX, input.position.x);
        }
      }
    }
    for (const position of Object.values(state.nodePositions)) rightmostX = Math.max(rightmostX, position.x);
    const xOffset = rightmostX !== -Infinity && closestX !== Infinity ? rightmostX - closestX + 250 : 0;
    const positions = { ...state.nodePositions };
    const importedIds = new Set(remap.values());
    let unpositioned = 0;

    for (const input of graph.nodes) {
      const id = remap.get(input.id);
      const prior = byId.get(id);
      byId.set(id, { id, data: {
        ...prior?.data,
        title: prior?.data?.customTitle ? prior.data.title : input.title,
        sourceTitle: input.title,
        nodeType: input.type,
        kind: graph.legacy && prior?.data.nodeType === input.type ? prior.data.kind : input.kind,
        parentId: remap.get(input.parentId) ?? null,
        nature: input.nature,
        site: input.site ?? (!refresh ? prior?.data.site : undefined),
        definitionSites: input.definitionSites ?? (!input.site && !refresh ? prior?.data.definitionSites : undefined),
        declarationSites: input.declarationSites ?? (!input.site && !refresh ? prior?.data.declarationSites : undefined),
        origin, identity: input.identity ?? prior?.data?.identity,
        legacy: graph.legacy,
      } });
      if (!positions[id] && input.position) positions[id] = { x: input.position.x + xOffset, y: input.position.y };
      else if (!positions[id]) {
        const right = Math.max(rightmostX, furthestX + xOffset);
        const x = right === -Infinity ? 0 : right + 250;
        positions[id] = { x: x + (unpositioned % 5) * 280, y: 120 + Math.floor(unpositioned / 5) * 150 };
        unpositioned++;
      }
    }

    // A refresh replaces relationships from this scan; explicit edits stay in the workspace.
    const edges = state.customEdges.filter(edge => !refresh || edge.origin !== origin);
    const edgeIndex = new Map(edges.map((edge, index) => [edgeKey(edge), index]));
    for (const [index, input] of graph.edges.entries()) {
      const edge = { ...input, source: remap.get(input.source), target: remap.get(input.target), origin };
      const key = edgeKey(edge);
      const existing = edgeIndex.get(key);
      if (existing !== undefined) {
        if (edges[existing].origin === origin) edges[existing] = { ...edge, id: edges[existing].id };
        continue;
      }
      const previous = originalEdges.get(key);
      edge.id = previous?.id ?? availableId(input.id, used, `import-edge-${index + 1}`);
      edgeIndex.set(key, edges.length);
      edges.push(edge);
    }

    if (refresh) {
      const referenced = new Set(edges.filter(edge => edge.origin !== origin)
        .flatMap(edge => [edge.source, edge.target]));
      for (const [id, node] of byId) {
        if (node.data.origin !== origin || importedIds.has(id)) continue;
        if (referenced.has(id)) byId.set(id, { ...node, data: { ...node.data, origin: undefined, manual: true } });
        else byId.delete(id);
      }
    }

    const cleaned = cleanReferences([...byId.values()], edges, state, positions);
    return {
      state: {
        ...state, ...cleaned,
        projectDiagnostics: { ...state.projectDiagnostics, [origin]: graph.diagnostics },
      },
      addedNodes,
      addedEdges: edges.filter(edge => !originalEdges.has(edgeKey(edge))).length,
      matchedNodes: matched.size,
      removedNodes: state.customNodes.length + addedNodes - byId.size,
      warnings,
    };
  }

  function cleanReferences(nodes, edges, state, positions = state.nodePositions) {
    const ids = new Set(nodes.map(node => node.id));
    const keepKeys = record => Object.fromEntries(Object.entries(record).filter(([id]) => ids.has(id)));
    return {
      customNodes: nodes.map(node => node.data.parentId && !ids.has(node.data.parentId)
        ? { ...node, data: { ...node.data, parentId: null } } : node),
      customEdges: edges.filter(edge => ids.has(edge.source) && ids.has(edge.target)),
      hiddenNodeIds: state.hiddenNodeIds.filter(id => ids.has(id)),
      quickJumpIds: state.quickJumpIds?.filter(id => ids.has(id)) ?? null,
      nodePositions: keepKeys(positions),
      perNode: keepKeys(state.perNode),
    };
  }

  function exportGraph(state) {
    const nodes = new Map(state.customNodes.map(node => [node.id, node]));
    const origins = new Set(state.customNodes.map(node => node.data.origin));
    const [origin] = origins;
    const project = origins.size === 1 && origin?.startsWith('project:') ? origin.slice(8) : null;
    const oneOrigin = origins.size === 1;
    return {
      version: 3,
      ...(project ? { projectId: project } : {}),
      nodes: state.customNodes.map(node => ({
        id: node.id,
        ...(oneOrigin && node.data.identity ? { identity: node.data.identity } : {}),
        type: node.data.nodeType,
        kind: node.data.kind ?? node.data.nodeType,
        ...(node.data.nature ? { nature: node.data.nature } : {}),
        title: node.data.title,
        parentId: node.data.parentId ?? null,
        parentName: nodes.get(node.data.parentId)?.data.title ?? null,
        position: state.nodePositions[node.id] ?? null,
        ...(node.data.site ? { site: node.data.site } : {}),
        ...(node.data.definitionSites ? { definitionSites: node.data.definitionSites } : {}),
        ...(node.data.declarationSites ? { declarationSites: node.data.declarationSites } : {}),
      })),
      edges: state.customEdges.map(edge => ({
        id: edge.id, source: edge.source, target: edge.target, label: edge.label, kind: edge.kind,
        type: edge.kind === 'contains' ? 'contains' : 'use',
        sites: edge.sites ?? [],
      })),
      diagnostics: Object.values(state.projectDiagnostics).flat(),
    };
  }

  function exportDot(state, colors) {
    const quote = value => '"' + String(value).replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"').replace(/\r\n?|\n/g, '\\n') + '"';
    const lines = ['digraph fortran_deps {', '  rankdir=LR;', '  node [shape=box style=filled fontname="Avenir"];',
      '  edge [fontname="Avenir"];'];
    for (const node of state.customNodes) {
      const { title, nodeType } = node.data;
      lines.push(`  ${quote(node.id)} [fillcolor=${quote(colors[nodeType] || '#aaa')} label=${quote(title + '\n(' + nodeType + ')')}];`);
    }
    for (const edge of state.customEdges) {
      lines.push(`  ${quote(edge.source)} -> ${quote(edge.target)} [label=${quote(edge.label)}];`);
    }
    return lines.concat('}', '').join('\n');
  }

  function owningModules(nodes) {
    const byId = new Map(nodes.map(node => [node.id, node]));
    const owners = new Map();
    for (const node of nodes) {
      const children = [];
      let current = node;
      while (current && !owners.has(current.id)) {
        children.push(current.id);
        if (current.data.nodeType === 'module' || ['external_module', 'external_submodule'].includes(current.data.kind)) {
          owners.set(current.id, current.id);
          break;
        }
        current = byId.get(current.data.parentId);
      }
      const module = owners.get(current?.id) ?? null;
      for (const id of children) owners.set(id, module);
    }
    return owners;
  }

  function dependencyQuery(edges, start, { direction = 'out', group = 'all', end, cycle = false, nodes = [], members = [] } = {}) {
    const includes = group === 'calls' ? edge => ['calls', 'inferred_call', 'generic_specific'].includes(edge.kind)
      : group === 'modules' ? edge => ['uses_module', 'submodule_of'].includes(edge.kind)
        : edge => !['contains', 'link'].includes(edge.kind);
    const from = direction === 'in' ? 'target' : 'source';
    const to = direction === 'in' ? 'source' : 'target';
    let relationships = edges.filter(includes);
    if (group === 'modules' && nodes.length) {
      const owners = owningModules(nodes);
      const owner = id => owners.get(id) ?? id;
      start = owner(start);
      if (end) end = owner(end);
      relationships = relationships.map(edge => ({ ...edge, source: owner(edge.source), target: owner(edge.target) }));
    }
    if (!cycle && end === start) return { nodeIds: new Set([start]), edgeIds: new Set(), found: true };
    const adjacent = groupBy(relationships, edge => edge[from]);
    const queue = [start, ...members];
    const paths = new Map(queue.map(id => [id, null]));
    const links = new Set();
    function pathTo(last) {
      const nodeIds = new Set([last[to]]);
      const edgeIds = new Set();
      for (let edge = last; edge; edge = paths.get(edge[from])) {
        nodeIds.add(edge[from]);
        edgeIds.add(edge.id);
      }
      return { nodeIds, edgeIds, found: true };
    }

    for (let index = 0; index < queue.length; index++) {
      for (const edge of adjacent.get(queue[index]) || []) {
        const target = edge[to];
        if ((cycle && target === start) || (!cycle && end && target === end)) return pathTo(edge);
        links.add(edge.id);
        if (paths.has(target)) continue;
        paths.set(target, edge);
        queue.push(target);
      }
    }
    if (end || cycle) return { nodeIds: new Set([start]), edgeIds: new Set(), found: false };
    return { nodeIds: new Set(queue), edgeIds: links, found: true };
  }

  return { readGraph, mergeGraph, cleanReferences, exportGraph, exportDot, dependencyQuery, edgeKey, legacyKind, parseUseText, owningModules };
})();

if (typeof module !== 'undefined') module.exports = FortGraphModel;
