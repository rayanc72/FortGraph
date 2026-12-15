'use strict';

const FortGraphExport = (() => {
  const family = "Avenir, 'Avenir Next', FortGraphSans, sans-serif";
  const fontUrl = 'data:font/ttf;base64,' + FortGraphFont;
  const typeNames = { module: 'Module', subroutine: 'Procedure', external: 'External', symbol: 'Symbol' };
  // Small vector icons stay consistent even when the reader has no emoji font.
  const icons = {
    module: 'M2 3H7C4 -1 12 -1 9 3H14V8C18 5 18 13 14 10V15H9C12 11 4 11 7 15H2V10C6 13 6 5 2 8Z',
    subroutine: 'M6 0H10L10.5 2L12 3L14 2L16 5L14.5 6.5V9.5L16 11L14 14L12 13L10.5 14L10 16H6L5.5 14L4 13L2 14L0 11L1.5 9.5V6.5L0 5L2 2L4 3L5.5 2ZM5 8A3 3 0 1 0 11 8A3 3 0 1 0 5 8',
    external: 'M0 4L8 0L16 4L8 8ZM0 5L7 9V16L0 12ZM9 9L16 5V12L9 16Z',
    symbol: 'M8 0L15 8L8 16L1 8Z',
  };

  let fontReady;
  async function loadFont() {
    if (!fontReady) {
      const face = new FontFace('FortGraphSans', `url(${fontUrl})`);
      fontReady = face.load().then(font => document.fonts.add(font));
    }
    await fontReady;
  }

  let measuring;
  function measure(label, size) {
    measuring ??= document.createElement('canvas').getContext('2d');
    measuring.font = `${size}px ${family}`;
    return measuring.measureText(label).width;
  }

  function number(value) {
    return Math.round(value * 100) / 100;
  }

  function point({ x, y }) {
    return `${number(x)} ${number(y)}`;
  }

  function text(label, x, y, size, color) {
    const safe = label.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '\ufffd')
      .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    return `<text x="${number(x)}" y="${number(y + size * 0.34)}" font-size="${number(size)}" fill="${color}">${safe}</text>`;
  }

  function icon(type, x, y, color) {
    return `<path transform="translate(${number(x)} ${number(y)})" fill="${color}" fill-rule="evenodd" d="${icons[type]}"/>`;
  }

  function palette(snapshot, options) {
    const dark = snapshot.theme === 'dark' && options.background === 'theme';
    const mono = options.mono || snapshot.minimal;
    const ink = mono ? (dark ? '#ffffff' : '#111111') : (dark ? '#f8f9fc' : '#172030');
    const paper = dark ? (mono ? '#050505' : '#08111f') : '#ffffff';
    let background = dark ? '#08111f' : '#eef3fa';
    if (mono || options.background === 'white') background = paper;
    if (options.background === 'transparent') background = 'none';
    return {
      mono, ink, paper, background, gradients: mono ? new Map() : snapshot.gradients,
      focus: mono ? ink : dark ? '#f59e0b' : '#d97706',
      edge: mono ? ink : dark ? '#b5c8df' : '#53667b',
    };
  }

  function edgeDrawing(edge, colors, curved, compact) {
    const { points, path, focused } = edge;
    const stroke = path ? colors.focus : colors.mono ? colors.ink : edge.edgeColor;
    const width = path || focused ? 3 : compact ? 1.25 : 2;
    const dash = compact || edge.kind === 'contains' ? '' :
      ` stroke-dasharray="${edge.kind === 'inferred_call' ? '2 4' : '7 4'}"`;
    const end = points.at(-1);
    const previous = points.at(-2);
    const angle = Math.atan2(end.y - previous.y, end.x - previous.x);
    const angleDeg = number(angle * 180 / Math.PI);
    const size = compact ? 7 : 10;
    const tip = { x: end.x - 2 * Math.cos(angle), y: end.y - 2 * Math.sin(angle) };
    const base = { x: end.x - size * Math.cos(angle), y: end.y - size * Math.sin(angle) };
    let d = 'M' + point(points[0]);
    for (let i = 1; i < points.length - 1; i++) {
      const current = points[i];
      if (curved) {
        const next = points[i + 1];
        d += `Q${point(current)} ${point({ x: (current.x + next.x) / 2, y: (current.y + next.y) / 2 })}`;
      } else d += 'L' + point(current);
    }
    d += 'L' + point(base);
    const opacity = edge.dim ? 0.12 : path || focused ? 1 : 0.82;
    return `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${width}" stroke-opacity="${opacity}"${dash}/>
      <path transform="translate(${point(tip)}) rotate(${angleDeg})" fill="${stroke}" fill-opacity="${opacity}"
        d="M0 0L-${size} ${size / 2}V-${size / 2}Z"/>`;
  }

  function edgeLabel(edge, colors, size) {
    if (!edge.labelBox) return '';
    const { x, y, width, height } = edge.labelBox;
    const { anchor } = edge;
    const displaced = x !== anchor.x || y !== anchor.y;
    const leader = displaced ? `<path d="M${point(anchor)}L${point(edge.labelBox)}" fill="none" stroke="${colors.edge}"/>` : '';
    return `<g opacity="${edge.dim ? 0.19 : 1}">${leader}
      <rect x="${number(x - width / 2)}" y="${number(y - height / 2)}" width="${width}" height="${height}" rx="4" fill="${colors.paper}"/>
      ${text(edge.label, x, y, size, colors.ink)}</g>`;
  }

  function nodeDrawing(node, colors, compact) {
    const { x, y, width, height, lines, fontSize, type, focused, neighbor } = node;
    const left = x - width / 2;
    const top = y - height / 2;
    const fill = colors.gradients.has(type) ? `url(#color-${type})` : colors.mono ? colors.paper : node.color;
    const ink = colors.mono ? colors.ink : '#ffffff';
    const stroke = focused ? colors.focus : colors.mono ? colors.ink : node.color;
    const border = focused ? 3.5 : neighbor ? 2 : 1;
    const longest = lines.reduce((max, line) => Math.max(max, measure(line, fontSize)), 0);
    const size = Math.min(fontSize, fontSize * (width - 24) / Math.max(1, longest),
      (height - 22) / (lines.length * 1.2));
    const labels = lines.map((line, index) =>
      text(line, x, y + (index - (lines.length - 1) / 2) * size * 1.2, size, ink));
    return `<g opacity="${node.dim ? 0.18 : 1}">
      <rect x="${number(left)}" y="${number(top)}" width="${width}" height="${height}" rx="10"
        fill="${fill}" stroke="${stroke}" stroke-width="${border}"/>
      ${compact && !colors.mono ? '' : icon(type, left + 10, top + 9, ink)}
      ${labels.join('')}</g>`;
  }

  function drawing(snapshot, layout, options) {
    const colors = palette(snapshot, options);
    const { nodes, edges, compact } = layout;
    const parts = [];
    for (const [type, stops] of colors.gradients) {
      const ramp = stops.map((rgb, index) =>
        `<stop offset="${index / (stops.length - 1)}" stop-color="rgb(${rgb.join(',')})"/>`);
      parts.push(`<defs><linearGradient id="color-${type}" x2="1" y2="1">${ramp.join('')}</linearGradient></defs>`);
    }
    for (const edge of edges) parts.push(edgeDrawing(edge, colors, options.curved, compact));
    for (const edge of edges) parts.push(edgeLabel(edge, colors, snapshot.edgeSize));
    for (const node of nodes) parts.push(nodeDrawing(node, colors, compact));
    const entries = Object.keys(typeNames).filter(type => nodes.some(n => n.type === type));
    const legend = entries.map((type, index) => {
      const color = colors.mono ? colors.ink : nodes.find(n => n.type === type).color;
      return icon(type, index * 110 + 10, 0, color) + text(typeNames[type], index * 110 + 65, 8, 13, colors.ink);
    }).join('');
    return { content: parts.join(''), legend, legendWidth: entries.length * 110, colors };
  }

  function frame(layout, drawing, options) {
    const { width, height, bounds, zoom, view } = layout;
    const { content, colors, legendWidth } = drawing;
    const includeLegend = options.legend && legendWidth > 0;
    // Reserve just enough inset for the outermost node at a rounded corner.
    const padding = Math.max(options.padding, Math.ceil(options.radius * (1 - Math.SQRT1_2)));
    const contentHeight = height + (includeLegend ? 44 : 0);
    let outerWidth = Math.max(width, includeLegend ? legendWidth : 0) + 2 * padding + 6;
    let outerHeight = contentHeight + 2 * padding + 6;
    // Expand the frame in whole ratio units so neither axis crops or stretches the graph.
    const ratio = options.aspect === 'auto' ? null : options.aspect.split(':').map(Number);
    if (ratio) {
      const units = Math.ceil(Math.max(outerWidth / ratio[0], outerHeight / ratio[1]));
      outerWidth = units * ratio[0];
      outerHeight = units * ratio[1];
    }
    const radius = Math.min(options.radius, outerHeight / 2, outerWidth / 2);
    const left = (outerWidth - width) / 2;
    const top = (outerHeight - contentHeight) / 2;
    const frameRect = `width="${outerWidth}" height="${outerHeight}" rx="${radius}"`;
    const crop = view ? `<clipPath id="viewport"><rect x="${left}" y="${top}" width="${width}" height="${height}"/></clipPath>` : '';
    const transform = `translate(${left} ${top}) scale(${zoom}) translate(${-bounds.x1} ${-bounds.y1})`;
    const key = includeLegend ?
      `<g transform="translate(${(outerWidth - legendWidth) / 2} ${top + height + 24})">${drawing.legend}</g>` : '';
    const outline = colors.background === '#ffffff' ? ' stroke="#cecece" stroke-width="2"' : '';
    const body = `<defs><clipPath id="frame"><rect ${frameRect}/></clipPath>${crop}</defs>
      <g clip-path="url(#frame)" font-family="${family}" text-anchor="middle">
        <rect ${frameRect} fill="${colors.background}"${outline}/>
        <g${view ? ' clip-path="url(#viewport)"' : ''}><g transform="${transform}">${content}</g></g>
        ${key}
      </g>`;
    return { body, width: outerWidth, height: outerHeight, ratio };
  }

  function dimensions(frame, options, customSize) {
    if (options.format === 'pdf' || options.format === 'svg') {
      const scale = options.format === 'pdf' ? Math.min(0.75, 14400 / Math.max(frame.width, frame.height)) : 1;
      return { width: frame.width * scale, height: frame.height * scale };
    }
    const { width, height } = frame;
    let requested = Number(options.scale);
    if (options.scale === 'custom') {
      requested = customSize.height ? customSize.height / height : (customSize.width || width * 2) / width;
    }
    if (!Number.isFinite(requested) || requested <= 0) throw new Error('Enter a positive image size.');
    // Avoid oversized browser canvases. Always report the actual output dimensions.
    const limit = Math.min(8192 / width, 8192 / height, Math.sqrt(16_000_000 / (width * height)));
    if (requested > limit && frame.ratio) {
      const [w, h] = frame.ratio;
      const units = Math.floor(width * limit / w);
      return { width: units * w, height: units * h, limited: true };
    }
    const scale = Math.min(requested, limit);
    const round = value => Math.max(1, scale < requested ? Math.floor(scale * value) : Math.round(scale * value));
    return { width: round(width), height: round(height), limited: scale < requested };
  }

  function svg(frame, { width, height }, embedFallback = true) {
    const style = embedFallback ? `<style>@font-face{font-family:FortGraphSans;src:url(${fontUrl})}</style>` : '';
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${frame.width} ${frame.height}">${style}${frame.body}</svg>`;
  }

  function imageBlob(frame, dimensions) {
    return new Blob([svg(frame, dimensions)], { type: 'image/svg+xml' });
  }

  async function raster(image, dimensions, format) {
    const canvas = document.createElement('canvas');
    canvas.width = dimensions.width;
    canvas.height = dimensions.height;
    try {
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Could not create the export canvas.');
      if (format === 'jpeg') {
        context.fillStyle = '#fff';
        context.fillRect(0, 0, canvas.width, canvas.height);
      }
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const type = 'image/' + format;
      const blob = await new Promise(resolve => canvas.toBlob(resolve, type, 0.96));
      if (blob?.type !== type) throw new Error('Try a smaller resolution.');
      return blob;
    } finally {
      canvas.width = canvas.height = 0;
    }
  }

  async function localAvenir() {
    if (!window.queryLocalFonts) return null;
    try {
      const faces = await window.queryLocalFonts({ postscriptNames: ['Avenir-Roman', 'Avenir-Book'] });
      const face = faces.find(face => face.postscriptName === 'Avenir-Roman') ?? faces[0];
      if (!face) return null;
      const bytes = new Uint8Array(await (await face.blob()).arrayBuffer());
      if (new DataView(bytes.buffer).getUint32(0) !== 0x00010000) return null;
      let binary = '';
      for (let i = 0; i < bytes.length; i += 16384) binary += String.fromCharCode(...bytes.subarray(i, i + 16384));
      return btoa(binary);
    } catch {
      return null;
    }
  }

  async function pdf(frame, dimensions) {
    const avenir = await localAvenir();
    const { width, height } = dimensions;
    const documentPdf = new jspdf.jsPDF({
      orientation: width > height ? 'landscape' : 'portrait', unit: 'pt', format: [width, height],
      compress: true, putOnlyUsedFonts: true,
    });
    const name = avenir ? 'Avenir' : 'FortGraphSans';
    documentPdf.addFileToVFS(name + '.ttf', avenir || FortGraphFont);
    documentPdf.addFont(name + '.ttf', name, 'normal');
    const source = new DOMParser().parseFromString(svg(frame, dimensions, false), 'image/svg+xml');
    if (source.querySelector('parsererror')) throw new Error('Could not read the graph artwork.');
    await documentPdf.svg(source.documentElement, { width, height });
    return { blob: documentPdf.output('blob'), font: avenir ? 'Avenir' : 'IBM Plex Sans' };
  }

  return { loadFont, measure, drawing, frame, dimensions, imageBlob, raster, pdf };
})();
