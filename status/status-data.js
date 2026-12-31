(() => {
  'use strict';
  const UPTIME_URL = 'https://raw.githubusercontent.com/chasefkss-creator/boof.life/uptime/uptime.json';
  const FRESH_FOR = 45 * 60 * 1000;
  const CLOCK_SKEW = 5 * 60 * 1000;
  const SERVICE_LABELS = {
    operational: 'Operational',
    degraded: 'Degraded',
    outage: 'Outage',
    maintenance: 'Maintenance',
    unknown: 'Unknown',
  };
  const SUMMARIES = [
    ['outage', 'Service outage'],
    ['degraded', 'Some services are degraded'],
    ['maintenance', 'Maintenance in progress'],
    ['unknown', 'Some service statuses are unknown'],
  ];

  function uptimeIsFresh(uptime) {
    const age = Date.now() - Date.parse(uptime?.checkedAt);
    return age >= -CLOCK_SKEW && age <= FRESH_FOR; // False for an invalid date.
  }

  function uptimeFor(uptime, id) {
    const services = uptime?.services;
    return services && Object.hasOwn(services, id) && isObject(services[id]) ? services[id] : null;
  }

  // A manual status always wins. Checks only fill in for "unknown".
  function withCurrentStatus(service, uptime) {
    const manual = Object.hasOwn(SERVICE_LABELS, service.status) ? service.status : 'unknown';
    const ok = uptimeIsFresh(uptime) ? uptimeFor(uptime, service.id)?.ok : undefined;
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

  async function fetchJson(url) {
    const response = await fetch(url, {
      cache: 'no-store',
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  }

  function isObject(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }

  function validStatus(doc) {
    return Array.isArray(doc?.services) && doc.services.every(service => typeof service?.id === 'string')
      && Array.isArray(doc.incidents) && doc.incidents.every(isObject);
  }

  window.boofStatus = {
    UPTIME_URL, FRESH_FOR, SERVICE_LABELS, fetchJson, isObject, validStatus,
    uptimeIsFresh, uptimeFor, withCurrentStatus, summarize,
  };
})();
