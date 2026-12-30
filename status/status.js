(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const UPTIME_URL = 'https://raw.githubusercontent.com/chasefkss-creator/boof.life/uptime/uptime.json';
  const MINUTE = 60 * 1000;
  const DAY = 24 * 60 * MINUTE;
  const FRESH_FOR = 45 * MINUTE;
  const CLOCK_SKEW = 5 * MINUTE;
  const HISTORY_DAYS = 30;
  const SERVICE_LABELS = {
    operational: 'Operational',
    degraded: 'Degraded',
    outage: 'Outage',
    maintenance: 'Maintenance',
    unknown: 'Unknown',
  };
  // A probe only shows that something answered, so it gets weaker wording.
  const CHECK_LABELS = {
    operational: 'Check passing',
    outage: 'Check failing',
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

  let statusDoc = null;
  let uptime = null;
  let uptimeState = 'loading'; // loading, ready or failed
  let expiryTimer;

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

  function plural(count, noun) {
    return `${count.toLocaleString()} ${noun}${count === 1 ? '' : 's'}`;
  }

  function isObject(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }

  function setSummary(text, value) {
    // Rewriting identical text could make a screen reader announce it again.
    if ($('summary').textContent !== text) $('summary').textContent = text;
    $('summary').dataset.status = value;
  }

  function uptimeIsFresh() {
    const age = Date.now() - Date.parse(uptime?.checkedAt);
    return age >= -CLOCK_SKEW && age <= FRESH_FOR; // False for an invalid date.
  }

  function uptimeFor(id) {
    const services = uptime?.services;
    return services && Object.hasOwn(services, id) && isObject(services[id]) ? services[id] : null;
  }

  // A manual status always wins. Checks only fill in for "unknown".
  function withCurrentStatus(service) {
    const manual = Object.hasOwn(SERVICE_LABELS, service.status) ? service.status : 'unknown';
    const ok = uptimeIsFresh() ? uptimeFor(service.id)?.ok : undefined;
    if (manual !== 'unknown' || typeof ok !== 'boolean') {
      return { ...service, status: manual, automated: false };
    }
    return { ...service, status: ok ? 'operational' : 'outage', automated: true };
  }

  function awaitingFirstUpdate({ updatedAt, services, incidents }) {
    return updatedAt === null && services.length > 0 && !incidents.length
      && services.every((s) => s.status === 'unknown');
  }

  function summarize(doc) {
    const { services, incidents } = doc;
    if (!services.length) return ['Status unknown', 'unknown'];
    if (awaitingFirstUpdate(doc)) return ['Awaiting first update', 'unknown'];
    const worst = SUMMARIES.find(([value]) => services.some((s) => s.status === value));
    if (worst) return [worst[1], worst[0]];
    if (incidents.some((i) => i.status !== 'resolved')) {
      return ['Incident in progress', 'degraded'];
    }
    return services.some((s) => s.automated)
      ? ['All checks passing', 'operational']
      : ['All services operational', 'operational'];
  }

  function describeUpdates(doc) {
    const parts = [];
    if (doc.updatedAt) parts.push(`Last manual update: ${formatDate(doc.updatedAt)}`);
    if (uptimeIsFresh()) parts.push(`Last automated check: ${formatDate(uptime.checkedAt)}`);
    return parts.join(' · ') || 'No current status updates';
  }

  // Oldest first. A day without valid observed checks has total 0.
  function dailyHistory(id) {
    const days = uptimeFor(id)?.days;
    const now = Date.now();
    return Array.from({ length: HISTORY_DAYS }, (_, index) => {
      const date = new Date(now - (HISTORY_DAYS - 1 - index) * DAY).toISOString().slice(0, 10);
      const day = isObject(days) && Object.hasOwn(days, date) ? days[date] : null;
      const valid = Number.isInteger(day?.passed) && Number.isInteger(day?.total)
        && day.passed >= 0 && day.total > 0 && day.passed <= day.total;
      return { date, passed: valid ? day.passed : 0, total: valid ? day.total : 0 };
    });
  }

  // Round down so that any failure keeps the figure below 100%.
  function percent({ passed, total }) {
    return `${Math.floor(passed * 10000 / total) / 100}%`;
  }

  function dayLevel({ passed, total }) {
    if (!total) return 'none';
    if (passed === total) return 'operational';
    return passed ? 'degraded' : 'outage';
  }

  function renderHistory(service) {
    const days = dailyHistory(service.id);
    const observed = days.filter((d) => d.total);
    const failed = observed.filter((d) => d.passed < d.total);
    const sum = {
      passed: observed.reduce((n, d) => n + d.passed, 0),
      total: observed.reduce((n, d) => n + d.total, 0),
    };

    const bars = el('div', undefined, 'bars');
    bars.setAttribute('role', 'img');
    let label = `${service.name}, daily uptime for the last ${HISTORY_DAYS} UTC days. `;
    if (!observed.length) label += 'No data.';
    else if (!failed.length) label += 'No failed checks on days with data.';
    else label += `Days with failed checks: ${failed.map((d) => `${d.date}, ${percent(d)}`).join('; ')}.`;
    bars.setAttribute('aria-label', label);
    bars.append(...days.map((day) => {
      const bar = el('span');
      bar.dataset.status = dayLevel(day);
      bar.title = day.total
        ? `${day.date} UTC: ${percent(day)}, ${day.passed} of ${plural(day.total, 'check')} passed`
        : `${day.date} UTC: no data`;
      return bar;
    }));

    const history = el('div', undefined, 'history');
    history.append(bars, el('small', observed.length
      ? `${percent(sum)} uptime · ${plural(sum.total, 'check')} · data for ${observed.length} of ${HISTORY_DAYS} days`
      : `No uptime data for the last ${HISTORY_DAYS} days`));
    return history;
  }

  function renderService(service) {
    const article = el('article');
    const row = el('div', undefined, 'service');
    const info = el('div');
    info.append(el('h3', service.name), el('p', service.description));
    row.append(info, badge(service.status, service.automated ? CHECK_LABELS : SERVICE_LABELS));
    article.append(row);
    if (uptime) article.append(renderHistory(service));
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

  function uptimeNote() {
    if (!uptime) {
      return uptimeState === 'loading' ? 'Loading uptime history…' : 'Uptime history is unavailable right now.';
    }
    const notes = [];
    if (uptimeState === 'failed') notes.push('Could not refresh uptime. Showing the last history loaded.');
    if (!uptimeIsFresh()) {
      notes.push(`Automated checks are out of date (last run: ${formatDate(uptime.checkedAt)}), so they are not used for current status.`);
    }
    return notes.join(' ');
  }

  function render() {
    if (!statusDoc) return;
    const doc = { ...statusDoc, services: statusDoc.services.map(withCurrentStatus) };
    const incidents = [...doc.incidents].sort((a, b) =>
      (a.status === 'resolved') - (b.status === 'resolved')
      || String(b.updatedAt).localeCompare(String(a.updatedAt)));

    $('services').replaceChildren(...(doc.services.length
      ? doc.services.map(renderService)
      : [el('p', 'No services listed.', 'empty')]));
    $('incidents').replaceChildren(...(incidents.length
      ? incidents.map((i) => renderIncident(i, doc.services))
      : [el('p', 'No incidents reported.', 'empty')]));
    $('legend').hidden = !uptime;
    $('uptime-note').textContent = uptimeNote();
    const updates = describeUpdates(doc);
    if ($('updated').textContent !== updates) $('updated').textContent = updates;
    setSummary(...summarize(doc));
  }

  async function fetchJson(url) {
    const response = await fetch(url, {
      cache: 'no-store',
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  }

  async function loadStatus() {
    try {
      const doc = await fetchJson('/status.json');
      if (!Array.isArray(doc?.services) || !Array.isArray(doc?.incidents)) {
        throw new Error('Unexpected format');
      }
      statusDoc = doc;
      render();
      $('notice').textContent = '';
    } catch (error) {
      console.error('Could not load status:', error);
      if (statusDoc) {
        $('notice').textContent = 'Could not refresh. Showing the last status loaded.';
      } else {
        setSummary('Status unavailable', 'unknown');
        $('notice').textContent = 'Could not load the current status. Try refreshing.';
      }
    }
  }

  // Optional: the page works from status.json alone if this fails.
  async function loadUptime() {
    try {
      const doc = await fetchJson(UPTIME_URL);
      if (!isObject(doc) || !isObject(doc.services)) throw new Error('Unexpected format');
      uptime = doc;
      uptimeState = 'ready';
      clearTimeout(expiryTimer);
      if (uptimeIsFresh()) {
        // Drop the sampled status on time if the page is left open.
        expiryTimer = setTimeout(render, Date.parse(uptime.checkedAt) + FRESH_FOR - Date.now() + 1000);
      }
    } catch (error) {
      console.warn('Could not load uptime history:', error);
      uptimeState = 'failed';
    }
    render();
  }

  async function load() {
    $('refresh').disabled = true;
    try {
      await Promise.all([loadStatus(), loadUptime()]);
    } finally {
      $('refresh').disabled = false;
    }
  }

  $('refresh').addEventListener('click', load);
  load();
})();
