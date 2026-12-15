'use strict';

const FortGraphExportPanel = (() => {
  const preferenceKey = 'fdt-export';
  const savedFields = ['format', 'scale', 'width', 'height', 'aspect', 'background', 'radius', 'padding', 'legend', 'mono', 'curved', 'optimize'];

  function bind(dialog, { snapshot, selectionName, preference, savePreference, download }) {
    const form = document.getElementById('graph-export-form');
    const fields = form.elements;
    const controls = form.querySelector('.export-settings');
    const submit = form.querySelector('.export-download');
    const preview = document.getElementById('export-preview');
    const status = document.getElementById('graph-export-status');
    const counts = document.getElementById('export-counts');
    const size = document.getElementById('export-size');
    const selection = document.getElementById('export-selection');
    const transparent = fields.background.querySelector('[value="transparent"]');
    let graph, layout, drawing, output;
    let previewUrl, timer, revision = 0;
    let customSize = {};
    let preferredBackground = fields.background.value;

    function loadPreferences() {
      let saved;
      try { saved = JSON.parse(preference(preferenceKey, '{}')); }
      catch { return; }
      if (!saved || typeof saved !== 'object') return;
      // Older previews automatically saved the former default on every open.
      if (!saved.aspect && saved.background === 'theme') saved.background = 'white';
      for (const key of savedFields) {
        const field = fields[key];
        const value = saved[key];
        if (field.type === 'checkbox') {
          if (typeof value === 'boolean') field.checked = value;
        } else if (key === 'width' || key === 'height') {
          if (Number.isInteger(value) && value >= 1 && value <= 8192) customSize = { [key]: value };
        } else if (field.type === 'range') {
          if (Number.isFinite(value)) field.value = value;
        } else if (Array.from(field.options || field).some(item => item.value === value)) {
          field.value = value;
        }
      }
      preferredBackground = fields.background.value;
    }

    function readOptions() {
      const format = fields.format.value;
      const area = fields.area.value;
      const raster = format === 'png' || format === 'jpeg';
      const custom = raster && fields.scale.value === 'custom';
      document.getElementById('export-resolution').hidden = !raster;
      form.querySelector('.export-dimensions').hidden = !custom;
      fields.width.disabled = fields.height.disabled = !custom;
      fields.optimize.disabled = area === 'view' || graph.areas[area].nodes.length < 2;
      transparent.disabled = format === 'jpeg';
      fields.background.value = transparent.disabled && preferredBackground === 'transparent' ? 'white' : preferredBackground;
      for (const key of ['radius', 'padding']) {
        fields[key].nextElementSibling.value = fields[key].value + ' px';
      }
      submit.textContent = 'Download ' + format.toUpperCase();
      return {
        area, format, scale: fields.scale.value, aspect: fields.aspect.value, background: fields.background.value,
        radius: fields.radius.valueAsNumber, padding: fields.padding.valueAsNumber,
        legend: fields.legend.checked, mono: fields.mono.checked, curved: fields.curved.checked,
        optimize: fields.optimize.checked && !fields.optimize.disabled,
      };
    }

    function setStatus(message, error = false) {
      status.textContent = message;
      status.toggleAttribute('data-error', error);
    }

    function releasePreview() {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      previewUrl = null;
      output = null;
    }

    function describe(area) {
      if (area === 'view') return 'Uses the current pan and zoom.';
      if (area === 'path') return 'Only highlighted nodes and relationships.';
      if (area === 'module') return selectionName(graph.owner);
      if (graph.selected) return 'Selected · ' + selectionName(graph.selected);
      return graph.areas.path ? '' : 'Select a node or trace a path for more export areas.';
    }

    async function refresh(current, options) {
      try {
        await FortGraphExport.loadFont();
        if (current !== revision) return;
        layout ??= FortGraphExportLayout.layout(graph, options, FortGraphExport.measure);
        drawing ??= FortGraphExport.drawing(graph, layout, options);
        const frame = FortGraphExport.frame(layout, drawing, options);
        const dimensions = FortGraphExport.dimensions(frame, options, customSize);
        const { width, height, limited } = dimensions;
        const { format } = options;
        if (!fields.width.disabled) {
          if (limited && (customSize.width || customSize.height)) {
            throw new Error(`Choose a smaller size, up to ${width} × ${height} px for this graph.`);
          }
          fields.width.value = width;
          fields.height.value = height;
        }
        const svg = FortGraphExport.imageBlob(frame, dimensions);
        releasePreview();
        previewUrl = URL.createObjectURL(svg);
        preview.src = previewUrl;
        await preview.decode();
        if (current !== revision) return;
        preview.hidden = false;
        preview.parentElement.toggleAttribute('data-opaque', format === 'jpeg' || format === 'pdf');
        counts.textContent = `${layout.nodes.length} ${layout.nodes.length === 1 ? 'node' : 'nodes'} · ${layout.edges.length} ${layout.edges.length === 1 ? 'edge' : 'edges'}`;
        size.textContent = format === 'svg' ? 'Scalable SVG'
          : `${Number(width.toFixed(2))} × ${Number(height.toFixed(2))} ${format === 'pdf' ? 'pt' : 'px'}`;
        let message = '';
        if (limited) message = 'Resolution reduced to fit the browser canvas.';
        if (format === 'pdf') message = window.queryLocalFonts
          ? 'Allow local font access to embed Avenir in the PDF.' : 'PDF will use the bundled IBM Plex Sans font.';
        setStatus(message);
        const prefs = { ...options, ...customSize, background: preferredBackground, optimize: fields.optimize.checked };
        savePreference(preferenceKey, JSON.stringify(prefs, savedFields));
        output = { options, dimensions, frame, svg };
        submit.disabled = false;
      } catch (error) {
        if (current !== revision) return;
        releasePreview();
        preview.hidden = true;
        counts.textContent = size.textContent = '';
        setStatus(error.message, true);
      }
    }

    function update(edited) {
      clearTimeout(timer);
      const current = ++revision;
      submit.disabled = true;
      if (edited === 'width' || edited === 'height') {
        if (!fields[edited].validity.valid) {
          setStatus(`Enter a ${edited} between 1 and 8192 pixels.`, true);
          return;
        }
        customSize = { [edited]: fields[edited].valueAsNumber };
      }
      if (edited === 'background') preferredBackground = fields.background.value;
      if (['area', 'curved', 'optimize'].includes(edited)) layout = null;
      if (!layout || ['background', 'mono', 'format'].includes(edited)) drawing = null;
      const options = readOptions();
      selection.textContent = describe(options.area);
      timer = setTimeout(() => refresh(current, options), 45);
    }

    document.getElementById('graph-export-btn').addEventListener('click', () => {
      graph = snapshot();
      loadPreferences();
      for (const option of fields.area.options) option.disabled = !graph.areas[option.value];
      fields.area.querySelector('[value="path"]').textContent = graph.areas.path && !graph.pathMode
        ? 'Highlighted trace' : 'Highlighted path';
      fields.area.value = graph.areas.path ? 'path' : 'all';
      controls.disabled = false;
      controls.scrollTop = 0;
      setStatus('Preparing preview…');
      dialog.showModal();
      form.querySelector('input[name="format"]:checked').focus();
      update('area');
    });
    form.addEventListener('input', event => update(event.target.name));
    dialog.addEventListener('close', () => {
      ++revision;
      clearTimeout(timer);
      releasePreview();
      preview.hidden = true;
      preview.removeAttribute('src');
      counts.textContent = size.textContent = '';
      graph = layout = drawing = null;
    });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (submit.disabled || !output) return;
      const current = revision;
      const { options, dimensions, frame, svg } = output;
      const filename = 'fortran-deps.' + options.format;
      controls.disabled = submit.disabled = true;
      setStatus('Preparing ' + filename + '…');
      try {
        let blob = svg;
        let font;
        if (options.format === 'pdf') {
          ({ blob, font } = await FortGraphExport.pdf(frame, dimensions));
        } else if (options.format !== 'svg') {
          blob = await FortGraphExport.raster(preview, dimensions, options.format);
        }
        if (revision !== current) return;
        download(blob, filename);
        setStatus(`Download started for ${filename}.` + (font ? ` Embedded ${font}.` : ''));
      } catch (error) {
        if (revision === current) setStatus('Export failed. ' + error.message, true);
      } finally {
        if (revision === current) controls.disabled = submit.disabled = false;
      }
    });
  }

  return { bind };
})();
