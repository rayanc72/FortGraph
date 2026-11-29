'use strict';

const sourceScanDialog = document.getElementById('source-scan-dialog');
{
  const byId = id => document.getElementById(id);
  const form = byId('source-scan-form');
  const submit = byId('source-scan-submit');
  const closeButton = byId('source-scan-close');
  const projectId = byId('source-project-id');
  const selection = byId('source-file-summary');
  const status = byId('source-scan-status');
  const resultActions = byId('source-scan-result');
  const openGraph = byId('source-open-graph');
  const download = byId('source-download-json');
  const refresh = byId('source-scan-refresh');
  const fortranSuffix = /\.(?:f|for|ftn|f77|f90|f95|f03|f08|f18)$/i;
  if (location.protocol === 'file:') {
    form.hidden = true;
    byId('source-scan-requirements').hidden = true;
    byId('source-scan-local-help').hidden = false;
  }
  let files = [];
  let suggestedId = '';
  let worker = null;
  let workerBlobURL = null;
  let result = null;

  function countLabel(count, singular) {
    return `${count.toLocaleString()} ${singular}${count === 1 ? '' : 's'}`;
  }

  function report(message, error = false) {
    status.textContent = message;
    status.toggleAttribute('data-error', error);
  }

  function clearResult() {
    result = null;
    resultActions.hidden = true;
    refresh.checked = false;
    report('');
  }

  function stopWorker() {
    worker?.terminate();
    worker = null;
    if (workerBlobURL) URL.revokeObjectURL(workerBlobURL);
    workerBlobURL = null;
    form.querySelector('fieldset').disabled = false;
    closeButton.textContent = 'Close';
  }

  for (const type of ['folder', 'files']) {
    const input = byId('source-' + type);
    byId('choose-source-' + type).addEventListener('click', () => input.click());
    input.addEventListener('change', () => {
      const picked = Array.from(input.files);
      input.value = '';
      if (!picked.length) return;

      clearResult();
      files = picked.filter(file => file.name.lastIndexOf('.') > 0 && fortranSuffix.test(file.name)).map(file => ({
        file,
        path: file.webkitRelativePath?.split('/').slice(1).join('/') || file.name,
      }));
      const ignored = picked.length - files.length;
      selection.textContent = files.length
        ? `${countLabel(files.length, 'Fortran source file')} selected${ignored ? ` · ${countLabel(ignored, 'other file')} ignored` : ''}.`
        : 'No supported Fortran source files found in this selection.';
      const suggestion = picked[0].webkitRelativePath?.split('/')[0]
        || files[0]?.file.name.replace(fortranSuffix, '') || '';
      if (!projectId.value || projectId.value === suggestedId) projectId.value = suggestion;
      suggestedId = suggestion;
      submit.disabled = files.length === 0;
    });
  }

  form.addEventListener('input', () => { if (result) clearResult(); });
  form.addEventListener('submit', event => {
    event.preventDefault();
    const id = projectId.value.trim();
    if (worker || !files.length) return;
    if (!id) {
      report('Enter a project ID.', true);
      projectId.focus();
      return;
    }

    clearResult();
    try {
      const bundled = byId('source-scan-bundle').textContent.trim();
      const bundle = bundled ? JSON.parse(bundled) : null;
      if (bundle) workerBlobURL = URL.createObjectURL(new Blob([bundle.worker], { type: 'text/javascript' }));
      const job = new Worker(workerBlobURL || new URL('viewer/source-worker.js', document.baseURI), { type: 'module' });
      worker = job;
      form.querySelector('fieldset').disabled = true;
      closeButton.textContent = 'Cancel scan';
      report('Loading the Python runtime…');

      const fail = message => {
        if (worker !== job) return;
        stopWorker();
        report(message, true);
      };
      job.onerror = event => {
        event.preventDefault();
        fail('Could not start the source scanner. Try reloading the viewer.');
      };
      job.onmessageerror = () => fail('Could not read the scan result. Try scanning again.');
      job.onmessage = ({ data }) => {
        if (worker !== job) return;
        if (data.error) {
          fail(data.error);
          return;
        }
        if (data.progress) {
          report(data.progress);
          return;
        }
        stopWorker();
        try {
          const graph = JSON.parse(data.json);
          const summary = [
            countLabel(graph.nodes.length, 'node'),
            countLabel(graph.edges.length, 'relationship'),
            countLabel(graph.diagnostics.length, 'analysis notice'),
          ].join(' · ');
          result = { graph, json: data.json };
          openGraph.disabled = !graph.nodes.length;
          resultActions.hidden = false;
          report(summary + '.');
          (openGraph.disabled ? download : openGraph).focus();
        } catch {
          report('Could not read the scan result. Try scanning again.', true);
        }
      };
      job.postMessage({
        files, id, parserSource: bundle?.parser,
        inferFunctions: byId('source-infer-functions').checked,
        includeIntrinsics: byId('source-include-intrinsics').checked,
      });
    } catch (error) {
      stopWorker();
      report('Could not start the source scanner: ' + error.message, true);
    }
  });

  download.addEventListener('click', () => {
    if (!result) return;
    const name = result.graph.projectId.replace(/[^\w.-]+/g, '-').replace(/^[.-]+|[.-]+$/g, '');
    dl(result.json + '\n', (name || 'fortran-deps') + '.json', 'application/json');
  });
  openGraph.addEventListener('click', () => {
    if (!result) return;
    try {
      const message = importGraphData(result.graph, refresh.checked);
      if (!message) {
        report('Could not save the graph in this workspace. You can still download the JSON.', true);
        return;
      }
      sourceScanDialog.close();
      setTab('browse');
      byId('node-search').focus();
    } catch (error) {
      report('Could not open the graph: ' + error.message, true);
    }
  });
  closeButton.addEventListener('click', () => sourceScanDialog.close());
  sourceScanDialog.addEventListener('close', () => {
    stopWorker();
    clearResult();
    form.reset();
    files = [];
    suggestedId = '';
    submit.disabled = true;
    selection.textContent = 'Choose a source folder or one or more Fortran files.';
  });
}
