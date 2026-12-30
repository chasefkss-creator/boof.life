(() => {
  'use strict';
  const el = id => document.getElementById(id);
  const endpoints = [
    ['website', 'boof.life'], ['harbor-public', 'Game Harbor public'],
    ['frankly-chat', 'Frankly chat'], ['frankly-downloads', 'Frankly downloads'],
    ['boofbox', 'BoofBox'], ['tailscale', 'Tailscale'],
  ];
  const states = {
    scheduled: 'operational', 'not-scheduled': 'degraded',
    active: 'operational', failed: 'outage', inactive: 'degraded',
    activating: 'maintenance', deactivating: 'maintenance', unknown: 'unknown',
  };
  let api, generation = 0, staleTimer;
  const validTime = seconds => Number.isFinite(seconds) && seconds > 0 && seconds <= 8.64e12;
  const date = seconds => new Date(seconds * 1000).toLocaleString();

  function node(tag, text, className) {
    const element = document.createElement(tag);
    if (text) element.textContent = text;
    if (className) element.className = className;
    return element;
  }

  function metric(label, value, detail) {
    const item = node('div');
    item.append(node('small', label), node('strong', value || 'Unavailable'));
    if (detail) item.append(node('small', detail));
    return item;
  }

  function capacity(label, reading) {
    const {used, total} = reading || {};
    if (!Number.isFinite(used) || !Number.isFinite(total) || used < 0 || total <= 0 || used > total) {
      return metric(label);
    }
    const gib = bytes => (bytes / 2 ** 30).toFixed(1);
    const item = metric(label, Math.round(100 * used / total) + '%', gib(used) + ' of ' + gib(total) + ' GiB');
    const bar = node('meter');
    bar.max = total;
    bar.high = total * .85;
    bar.optimum = 0;
    bar.value = used;
    bar.setAttribute('aria-label', label);
    item.append(bar);
    return item;
  }

  function metrics({uptimeSeconds: seconds, load} = {}) {
    const uptime = Number.isFinite(seconds) && seconds >= 0
      ? Math.floor(seconds / 86400) + 'd ' + Math.floor(seconds / 3600 % 24) + 'h ' + Math.floor(seconds / 60 % 60) + 'm'
      : '';
    const averages = Array.isArray(load) && load.length === 3 && load.every(n => Number.isFinite(n) && n >= 0)
      ? load.map(n => n.toFixed(2)).join(' · ') : '';
    return [metric('Uptime', uptime), metric('CPU load', averages, '1 / 5 / 15 min averages')];
  }

  function service(label, value, detail) {
    const state = Object.hasOwn(states, value) ? value : 'unknown';
    const row = node('article', '', 'row');
    const info = node('div');
    info.append(node('strong', label));
    if (detail) info.append(node('small', detail));
    const badge = node('span', state.replace('-', ' '), 'badge');
    badge.dataset.status = states[state];
    row.append(info, badge);
    return row;
  }

  function privateLink(key, value) {
    // Require a bare tailnet URL. Keep the actual destinations out of public files.
    try {
      const url = new URL(value);
      if (value !== url.protocol + '//' + url.host + '/') return false;
      if (key === 'household') return url.protocol === 'https:' && url.hostname.endsWith('.ts.net');
      const [first, second] = url.hostname.split('.').map(Number);
      return url.protocol === 'http:' && /^\d+\.\d+\.\d+\.\d+$/.test(url.hostname)
        && first === 100 && second >= 64 && second <= 127;
    } catch {
      return false;
    }
  }

  function shortcuts(links) {
    for (const key of ['household', 'jarvis']) {
      const anchor = el('ops-' + key);
      const url = links?.[key];
      if (privateLink(key, url)) anchor.href = url;
      else anchor.removeAttribute('href');
    }
  }

  function display(data) {
    const vps = data?.vps || {};
    el('ops-metrics').replaceChildren(...metrics(vps), capacity('Memory used', vps.memory), capacity('Disk used', vps.disk));
    const services = Array.isArray(data?.services) ? data.services.filter(s => s?.label) : [];
    const backups = data?.backups;
    el('ops-services').replaceChildren(
      ...services.map(s => service(s.label, s.state, s.detail)),
      ...(!services.length ? [node('article', 'Service information unavailable.')] : []),
      service('Backup timer', backups?.state, validTime(backups?.lastRun)
        ? 'Last trigger · ' + date(backups.lastRun) : 'Last trigger unavailable')
    );
    shortcuts(data?.links);
  }

  async function refresh() {
    const button = el('ops-refresh');
    if (!api || button.disabled) return;
    const turn = generation;
    const message = el('ops-message');
    clearTimeout(staleTimer);
    message.textContent = 'Refreshing VPS information…';
    button.disabled = true;
    try {
      const data = await api('ops-overview', {});
      if (turn !== generation) return;
      if (!validTime(data?.sampledAt)) throw new Error('Missing sample time');
      display(data);
      const sampled = 'Sampled ' + date(data.sampledAt);
      const expires = data.sampledAt * 1000 + 300000 - Date.now();
      const stale = () => { message.textContent = sampled + ' · May be out of date. Refresh to check.'; };
      if (expires <= 0 || expires > 360000) stale();
      else {
        message.textContent = sampled;
        staleTimer = setTimeout(stale, expires);
      }
    } catch {
      if (turn !== generation) return;
      display(null);
      message.textContent = 'VPS information unavailable. Check your connection and refresh.';
    } finally {
      if (turn === generation) button.disabled = false;
    }
  }

  function endpoint([id, label]) {
    const row = node('article', '', 'row');
    const info = node('div');
    const result = node('small', 'Not checked');
    result.setAttribute('role', 'status');
    const button = node('button', 'Check');
    button.type = 'button';
    button.setAttribute('aria-label', 'Check ' + label);
    button.onclick = async () => {
      if (!api || button.disabled) return;
      const turn = generation;
      button.disabled = true;
      result.textContent = 'Checking…';
      result.removeAttribute('data-status');
      try {
        const data = await api('ops-check', {id});
        if (turn !== generation) return;
        if (data?.id !== id || typeof data.ok !== 'boolean') throw new Error('Invalid result');
        result.dataset.status = data.ok ? 'operational' : 'outage';
        result.textContent = [data.ok ? 'Passed' : 'Failed', new Date().toLocaleTimeString(), data.message].filter(Boolean).join(' · ');
      } catch {
        if (turn === generation) result.textContent = 'Check unavailable. Try again later.';
      } finally {
        if (turn === generation) button.disabled = false;
      }
    };
    info.append(node('strong', label), result);
    row.append(info, button);
    return row;
  }

  function close() {
    generation++;
    api = undefined;
    clearTimeout(staleTimer);
    shortcuts(null);
    for (const id of ['ops-checks', 'ops-services', 'ops-metrics', 'ops-message']) el(id).replaceChildren();
    el('ops-refresh').disabled = false;
  }

  function connect(send) {
    close();
    api = send;
    el('ops-checks').replaceChildren(...endpoints.map(endpoint));
    refresh();
  }

  el('ops-refresh').onclick = refresh;
  window.boofOverview = {connect, close};
})();
