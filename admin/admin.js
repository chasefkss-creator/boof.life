(() => {
  'use strict';

  // The save endpoint only exists on the local server; the live site uses the Friends panel.
  if (!['127.0.0.1', 'localhost'].includes(location.hostname)) return;

  const $ = (id) => document.getElementById(id);
  const SERVICE_STATUSES = ['operational', 'degraded', 'outage', 'maintenance', 'unknown'];
  const INCIDENT_STATUSES = ['investigating', 'identified', 'monitoring', 'resolved'];
  const SAVED = 'Saved locally. The public site will not change until you commit and push status.json with git.';

  const addLabel = $('incident-submit').textContent;
  const serviceSelects = new Map();
  let doc = null; // Last document loaded from or saved to the server.
  let editingId = null;
  let incidentBaseline = '';
  let needsReload = false;
  let busy = false;

  const capitalize = (text) => text[0].toUpperCase() + text.slice(1);
  const notify = (text) => { $('notice').textContent = text; };

  function el(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function formatDate(iso) {
    const date = new Date(iso);
    return Number.isNaN(date.getTime())
      ? 'unknown time'
      : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  }

  function isDocument(value) {
    return Array.isArray(value?.services) && Array.isArray(value?.incidents)
      && value.services.every((s) => SERVICE_STATUSES.includes(s?.status))
      && value.incidents.every((i) => INCIDENT_STATUSES.includes(i?.status));
  }

  // Unsaved edits

  const incidentValues = () => ({
    title: $('incident-title').value.trim(),
    message: $('incident-message').value.trim(),
    serviceId: $('incident-service').value,
    status: $('incident-status').value,
  });
  const incidentDirty = () => doc !== null && JSON.stringify(incidentValues()) !== incidentBaseline;
  const servicesDirty = () => doc !== null
    && doc.services.some((s) => serviceSelects.get(s.id)?.value !== s.status);
  const isDirty = () => servicesDirty() || incidentDirty();

  // Rendering

  function renderUpdated() {
    $('updated').textContent = `Last updated: ${doc.updatedAt ? formatDate(doc.updatedAt) : 'not yet'}`;
  }

  function renderServices() {
    serviceSelects.clear();
    const articles = doc.services.map((service) => {
      const article = el('article', undefined, 'service');
      const info = el('div');
      info.append(el('h3', service.name), el('p', service.description));
      const select = el('select');
      select.setAttribute('aria-label', `${service.name} status`);
      select.append(...SERVICE_STATUSES.map((s) => new Option(capitalize(s), s)));
      select.value = service.status;
      serviceSelects.set(service.id, select);
      article.append(info, select);
      return article;
    });
    $('services').replaceChildren(...(articles.length
      ? articles : [el('p', 'No services listed.', 'empty')]));

    $('incident-service').required = true;
    $('incident-service').replaceChildren(
      new Option('Choose a service', ''),
      ...doc.services.map((s) => new Option(s.name, s.id)),
    );
  }

  function renderIncidents() {
    const sorted = [...doc.incidents].sort((a, b) =>
      (a.status === 'resolved') - (b.status === 'resolved')
      || String(b.updatedAt).localeCompare(String(a.updatedAt)));
    const articles = sorted.map((incident) => {
      const article = el('article', undefined, 'incident');
      const badge = el('span', capitalize(incident.status), 'badge');
      badge.dataset.status = incident.status;
      const service = doc.services.find((s) => s.id === incident.serviceId);
      const edit = el('button', 'Edit');
      edit.type = 'button';
      edit.setAttribute('aria-label', `Edit ${incident.title}`);
      edit.addEventListener('click', () => startEdit(incident));
      article.append(
        badge,
        el('h3', incident.title),
        el('p', incident.message),
        el('small', `${service?.name ?? 'Unknown service'} · Started ${formatDate(incident.createdAt)} · Updated ${formatDate(incident.updatedAt)}`),
        edit,
      );
      return article;
    });
    $('incidents').replaceChildren(...(articles.length
      ? articles : [el('p', 'No incidents reported.', 'empty')]));
  }

  function resetIncidentForm() {
    editingId = null;
    $('incident-form').reset();
    $('incident-submit').textContent = addLabel;
    $('cancel-edit').hidden = true;
    incidentBaseline = JSON.stringify(incidentValues());
  }

  function startEdit(incident) {
    if (incidentDirty() && !confirm('Discard the unsaved changes in the incident form?')) return;
    editingId = incident.id;
    $('incident-title').value = incident.title;
    $('incident-message').value = incident.message;
    $('incident-service').value = incident.serviceId;
    // The service may have been removed; fall back to the placeholder.
    if ($('incident-service').selectedIndex < 0) $('incident-service').value = '';
    $('incident-status').value = incident.status;
    $('incident-submit').textContent = 'Save changes';
    $('cancel-edit').hidden = false;
    incidentBaseline = JSON.stringify(incidentValues());
    $('incident-title').focus();
  }

  // Server requests

  // Controls are locked during requests so nothing typed mid-save is lost.
  function setBusy(value) {
    busy = value;
    for (const root of [$('login'), $('editor')]) {
      for (const control of root.querySelectorAll('button, input, select, textarea')) {
        control.disabled = value;
      }
    }
  }

  async function load() {
    setBusy(true);
    notify('Loading…');
    try {
      const response = await fetch('/status.json', {
        cache: 'no-store',
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) throw new Error(`the server returned HTTP ${response.status}`);
      const next = await response.json();
      if (!isDocument(next)) throw new Error('status.json has an unexpected format');
      doc = next;
      needsReload = false;
      renderUpdated();
      renderServices();
      renderIncidents();
      resetIncidentForm();
      $('editor').hidden = false;
      notify('Loaded. Your token is checked when you save.');
    } catch (error) {
      notify(`Could not load status: ${error.message}.`);
    } finally {
      setBusy(false);
    }
  }

  // Returns true only when the server confirmed the save and doc was replaced.
  async function save(changes) {
    const token = $('token').value.trim();
    if (!token) {
      notify('Not saved. Enter your token, then save again.');
      $('token').focus();
      return false;
    }

    let focusToken = false;
    setBusy(true);
    notify('Saving…');
    try {
      let response;
      try {
        response = await fetch('/status.json', {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          // Includes the original updatedAt so the server can detect stale edits.
          body: JSON.stringify({ ...doc, ...changes }),
          signal: AbortSignal.timeout(15000),
        });
      } catch {
        notify('Could not confirm the save. Your edits are still here. Check that the local server is running, then save again.');
        return false;
      }

      const body = await response.json().catch(() => null);
      if (response.ok) {
        if (!isDocument(body)) {
          needsReload = true;
          notify('The server accepted the save but sent an unexpected response. Submit the token form to reload and check it.');
          return false;
        }
        doc = body;
        needsReload = false;
        renderUpdated();
        notify(SAVED);
        return true;
      }

      if (response.status === 409 || response.status === 412) {
        needsReload = true;
        notify('Not saved: the status changed since you loaded it. Your edits are still here. Copy anything you need, then submit the token form to load the latest version.');
      } else if (response.status === 401 || response.status === 403) {
        focusToken = true;
        notify('Not saved: the token was rejected. Your edits are still here. Correct the token, then save again.');
      } else {
        const detail = typeof body?.error === 'string' ? body.error : `HTTP ${response.status}`;
        notify(`Not saved: ${detail}. Your edits are still here.`);
      }
      return false;
    } finally {
      setBusy(false);
      if (focusToken) $('token').focus();
    }
  }

  // Events

  $('login').addEventListener('submit', (event) => {
    event.preventDefault();
    if (busy) return;
    if (!$('token').value.trim()) {
      notify('Enter your token.');
      $('token').focus();
      return;
    }
    if (isDirty()) {
      if (!needsReload) {
        notify('Your unsaved edits are still here. The token will be used when you save.');
        return;
      }
      if (!confirm('Load the latest version and discard your unsaved edits?')) return;
    }
    load();
  });

  // Each form saves only its own section, leaving unsaved edits in the other alone.
  $('services-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy || !doc) return;
    if (!servicesDirty()) {
      notify('No service changes to save.');
      return;
    }
    const services = doc.services.map((s) => ({ ...s, status: serviceSelects.get(s.id).value }));
    await save({ services });
  });

  $('incident-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy || !doc) return;
    const values = incidentValues();
    if (!values.title || !values.message || !values.serviceId) {
      notify('Not saved. Add a title, a message and a service.');
      return;
    }
    if (editingId && !incidentDirty()) {
      notify('No incident changes to save.');
      return;
    }
    const now = new Date().toISOString();
    const incidents = editingId
      ? doc.incidents.map((i) => (i.id === editingId ? { ...i, ...values, updatedAt: now } : i))
      : [{ id: crypto.randomUUID(), ...values, createdAt: now, updatedAt: now }, ...doc.incidents];
    if (await save({ incidents })) {
      renderIncidents();
      resetIncidentForm();
    }
  });

  $('cancel-edit').addEventListener('click', () => {
    if (incidentDirty() && !confirm('Discard your changes to this incident?')) return;
    resetIncidentForm();
  });

  window.addEventListener('beforeunload', (event) => {
    if (busy || isDirty()) event.preventDefault();
  });
  // Keep the token out of the back/forward cache.
  window.addEventListener('pagehide', () => { $('token').value = ''; });

  $('setup').hidden = true;
  $('login').hidden = false;
})();
