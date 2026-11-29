'use strict';

const FortGraphWorkspace = (() => {
  const format = 'fortgraph-workspace';
  const storageKey = 'fortran-dep-tracker-v1';
  const compressedPrefix = 'fortgraph-zlib-v1:';

  function fresh() {
    return {
      customNodes: [], customEdges: [], nodePositions: {}, hiddenNodeIds: [], perNode: {}, global: '',
      focusMode: false, textScale: 1, performanceMode: false, quickJumpIds: null, projectDiagnostics: {},
    };
  }

  function decode(value, model, { legacy = false } = {}) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid workspace.');
    const raw = value.format === format && value.version === 1 ? value.state : legacy ? value : null;
    if (!raw || !Array.isArray(raw.customNodes) || !Array.isArray(raw.customEdges)) {
      throw new Error('Expected a FortGraph workspace backup.');
    }

    const preferences = { ...fresh(), ...raw };
    const graph = model.readGraph({
      version: legacy ? 2 : 3,
      nodes: raw.customNodes.map(node => ({
        id: node.id, title: node.data?.title, type: node.data?.nodeType, kind: node.data?.kind,
        parentId: node.data?.parentId, parentName: node.data?.parentName, site: node.data?.site,
        definitionSites: node.data?.definitionSites,
        declarationSites: node.data?.declarationSites,
        nature: node.data?.nature,
        position: raw.nodePositions && Object.hasOwn(raw.nodePositions, node.id)
          ? raw.nodePositions[node.id] : undefined,
      })),
      edges: raw.customEdges,
      diagnostics: Object.values(raw.projectDiagnostics ?? {}).flat(),
    });
    const previousNodes = new Map(raw.customNodes.map(node => [node.id, node.data]));
    const previousEdges = new Map(raw.customEdges.map(edge => [edge.id, edge]));
    const customNodes = graph.nodes.map(node => {
      const { origin, identity, manual, customTitle, sourceTitle, legacy: previousLegacy } = previousNodes.get(node.id);
      return { id: node.id, data: {
        title: node.title, nodeType: node.type, kind: node.kind, parentId: node.parentId ?? null,
        ...(node.nature ? { nature: node.nature } : {}),
        ...(node.site ? { site: node.site } : {}),
        ...(node.definitionSites ? { definitionSites: node.definitionSites } : {}),
        ...(node.declarationSites ? { declarationSites: node.declarationSites } : {}),
        ...(typeof origin === 'string' ? { origin } : {}),
        ...(typeof identity === 'string' ? { identity } : {}),
        ...(typeof sourceTitle === 'string' ? { sourceTitle } : {}),
        ...(manual ? { manual: true } : {}),
        ...(customTitle ? { customTitle: true } : {}),
        ...(previousLegacy ? { legacy: true } : {}),
      } };
    });
    const usedIds = new Set(customNodes.map(node => node.id));
    const customEdges = graph.edges.map(edge => {
      const original = previousEdges.get(edge.id);
      const origin = original?.origin;
      if (legacy && original?.kind) edge.kind = original.kind;
      let id = edge.id;
      for (let suffix = 1; usedIds.has(id); suffix++) id = `${edge.id}-${suffix}`;
      usedIds.add(id);
      return { ...edge, id, ...(typeof origin === 'string' ? { origin } : {}) };
    });
    const storedNotes = preferences.perNode && typeof preferences.perNode === 'object' ? preferences.perNode : {};
    const validState = {
      ...fresh(),
      nodePositions: Object.fromEntries(graph.nodes.filter(node => node.position).map(node => [node.id, node.position])),
      perNode: Object.fromEntries(Object.entries(storedNotes).filter(([, note]) => typeof note === 'string')),
      global: typeof preferences.global === 'string' ? preferences.global : '',
      hiddenNodeIds: Array.isArray(preferences.hiddenNodeIds) ? preferences.hiddenNodeIds : [],
      quickJumpIds: Array.isArray(preferences.quickJumpIds) ? preferences.quickJumpIds : null,
      focusMode: preferences.focusMode === true,
      performanceMode: preferences.performanceMode === true,
      textScale: preferences.textScale >= 0.7 && preferences.textScale <= 2.2
        && typeof preferences.textScale === 'number' ? preferences.textScale : 1,
      projectDiagnostics: Object.fromEntries(Object.entries(preferences.projectDiagnostics || {})
        .filter(([, notes]) => Array.isArray(notes))),
    };
    return { ...validState, ...model.cleanReferences(customNodes, customEdges, validState) };
  }

  function encode(state) {
    return JSON.stringify({ format, version: 1, state });
  }

  function compress(json, codec) {
    const bytes = codec.zlibSync(codec.strToU8(json), { level: 1 });
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    }
    return compressedPrefix + btoa(binary);
  }

  function decompress(encoded, codec) {
    const bytes = Uint8Array.from(atob(encoded.slice(compressedPrefix.length)), char => char.charCodeAt(0));
    return codec.strFromU8(codec.unzlibSync(bytes));
  }

  function open(storage, model, codec) {
    let raw;
    try {
      raw = storage.getItem(storageKey);
    } catch {
      return { session: new Session(fresh(), () => {}), warning: 'Browser storage is unavailable. Export a workspace backup to save your work.' };
    }
    let state = fresh();
    let compressed = Boolean(raw?.startsWith(compressedPrefix));
    if (raw) {
      try {
        const parsed = JSON.parse(compressed ? decompress(raw, codec) : raw);
        state = decode(parsed, model, { legacy: parsed?.format == null });
      } catch {
        return { session: new Session(state, () => {}),
          warning: 'The saved workspace could not be read. This session is temporary. Export a workspace backup to keep your work.' };
      }
    }
    function persist(next) {
      const json = encode(next);
      if (!compressed || json.length < 4_000_000) {
        try {
          storage.setItem(storageKey, json);
          compressed = false;
          return;
        } catch (error) {
          if (!codec || error.name !== 'QuotaExceededError') throw error;
        }
      }
      storage.setItem(storageKey, compress(json, codec));
      compressed = true;
    }
    return { session: new Session(state, persist) };
  }

  class Session {
    constructor(state, persist) {
      this.state = state;
      this.persist = persist;
      this.history = [];
      this.future = [];
    }

    commit(patch, record = true) {
      const entries = Object.entries(patch).filter(([key, value]) => value !== this.state[key]);
      if (!entries.length) return false;
      const forward = Object.fromEntries(entries);
      const backward = Object.fromEntries(entries.map(([key]) => [key, this.state[key]]));
      this.replace({ ...this.state, ...forward });
      if (record) {
        this.history.push({ forward, backward });
        if (this.history.length > 80) this.history.shift();
        this.future.length = 0;
      }
      return true;
    }

    replace(state) {
      this.persist(state);
      this.state = state;
    }

    undo() {
      const step = this.history.at(-1);
      if (!step) return false;
      this.replace({ ...this.state, ...step.backward });
      this.history.pop();
      this.future.push(step);
      return true;
    }

    redo() {
      const step = this.future.at(-1);
      if (!step) return false;
      this.replace({ ...this.state, ...step.forward });
      this.future.pop();
      this.history.push(step);
      return true;
    }
  }

  return { fresh, decode, encode, open, Session };
})();

if (typeof module !== 'undefined') module.exports = FortGraphWorkspace;
