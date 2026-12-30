(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const SERVICE_LABELS = {
    operational: 'Operational',
    degraded: 'Degraded',
    outage: 'Outage',
    maintenance: 'Maintenance',
    unknown: 'Unknown',
  };
  const INCIDENT_LABELS = {
    investigating: 'Investigating',
    identified: 'Identified',
    monitoring: 'Monitoring',
    resolved: 'Resolved',
  };
  // Worst first: the first status any service has decides the summary.
  const SUMMARIES = [
    ['outage', 'Service outage'],
    ['degraded', 'Some services are degraded'],
    ['maintenance', 'Maintenance in progress'],
    ['unknown', 'Some service statuses are unknown'],
  ];

  let loaded = false;

  function el(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function badge(value, labels) {
    const known = Object.hasOwn(labels, value) ? value : 'unknown';
    const node = el('span', labels[known] ?? 'Unknown', 'badge');
    node.dataset.status = known;
    return node;
  }

  function formatDate(iso) {
    const date = new Date(iso);
    return Number.isNaN(date.getTime())
      ? 'unknown time'
      : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  }

  function setSummary(text, value) {
    $('summary').textContent = text;
    $('summary').dataset.status = value;
  }

  function awaitingFirstUpdate({ updatedAt, services, incidents }) {
    return updatedAt === null && services.length > 0 && !incidents.length
      && services.every((s) => s.status === 'unknown');
  }

  function summarize(doc) {
    const { services, incidents } = doc;
    if (!services.length) return ['Status unknown', 'unknown'];
    if (awaitingFirstUpdate(doc)) return ['Awaiting first update', 'unknown'];
    const statuses = services.map((s) =>
      Object.hasOwn(SERVICE_LABELS, s.status) ? s.status : 'unknown');
    const worst = SUMMARIES.find(([value]) => statuses.includes(value));
    if (worst) return [worst[1], worst[0]];
    if (incidents.some((i) => i.status !== 'resolved')) {
      return ['Incident in progress', 'degraded'];
    }
    return ['All services operational', 'operational'];
  }

  function renderService(service) {
    const article = el('article', undefined, 'service');
    const info = el('div');
    info.append(el('h3', service.name), el('p', service.description));
    article.append(info, badge(service.status, SERVICE_LABELS));
    return article;
  }

  function renderIncident(incident, services) {
    const article = el('article', undefined, 'incident');
    const service = services.find((s) => s.id === incident.serviceId);
    article.append(
      badge(incident.status, INCIDENT_LABELS),
      el('h3', incident.title),
      el('p', incident.message),
      el('small', `${service?.name ?? 'Unknown service'} · Started ${formatDate(incident.createdAt)} · Updated ${formatDate(incident.updatedAt)}`),
    );
    return article;
  }

  function render(doc) {
    const incidents = [...doc.incidents].sort((a, b) =>
      (a.status === 'resolved') - (b.status === 'resolved')
      || String(b.updatedAt).localeCompare(String(a.updatedAt)));

    $('services').replaceChildren(...(doc.services.length
      ? doc.services.map(renderService)
      : [el('p', 'No services listed.', 'empty')]));
    $('incidents').replaceChildren(...(incidents.length
      ? incidents.map((i) => renderIncident(i, doc.services))
      : [el('p', 'No incidents reported.', 'empty')]));
    $('updated').textContent = awaitingFirstUpdate(doc)
      ? 'No status updates yet'
      : `Last updated: ${doc.updatedAt ? formatDate(doc.updatedAt) : 'not yet'}`;
    setSummary(...summarize(doc));
  }

  async function load() {
    $('refresh').disabled = true;
    try {
      const response = await fetch('/status.json', {
        cache: 'no-store',
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const doc = await response.json();
      if (!Array.isArray(doc?.services) || !Array.isArray(doc?.incidents)) {
        throw new Error('Unexpected format');
      }
      render(doc);
      loaded = true;
      $('notice').textContent = '';
    } catch (error) {
      console.error('Could not load status:', error);
      if (loaded) {
        $('notice').textContent = 'Could not refresh. Showing the last status loaded.';
      } else {
        setSummary('Status unavailable', 'unknown');
        $('notice').textContent = 'Could not load the current status. Try refreshing.';
      }
    } finally {
      $('refresh').disabled = false;
    }
  }

  $('refresh').addEventListener('click', load);
  load();
})();
