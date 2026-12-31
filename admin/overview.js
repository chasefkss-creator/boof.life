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
  let api, generation = 0, accessRevision = 0, staleTimer;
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
      ? load.map(n => n.toFixed(2)) : [];
    const cpu = metric('CPU load · 1 min', averages[0], averages.length
      ? '5m ' + averages[1] + ' · 15m ' + averages[2] : '');
    return [metric('Uptime', uptime), cpu];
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

  function control(title, note, label) {
    const row = node('article', '', 'row');
    const info = node('div');
    const count = node('small');
    const button = node('button', label);
    button.type = 'button';
    info.append(node('strong', title), count, node('small', note));
    row.append(info, button);
    return {row, count, button};
  }

  const browsers = control('Admin browsers',
    'Revoking includes this browser. You stay signed in until this session ends, then need a new pairing code from Jarvis.',
    'Revoke all pairings');
  const codes = control('BoofBox friend codes', 'Canceling does not affect linked devices.', 'Cancel all pending codes');
  const accessMessage = node('p');
  accessMessage.setAttribute('role', 'status');
  const accessButtons = [browsers.button, codes.button];

  function showAccess(access) {
    const text = (key, one, many) => {
      const n = access?.[key];
      return Number.isInteger(n) && n >= 0 ? n + ' ' + (n === 1 ? one : many) : many + ' unavailable';
    };
    browsers.count.textContent = [
      text('browsers', 'browser pairing', 'browser pairings'),
      text('otherSessions', 'other signed-in session', 'other signed-in sessions'),
      text('pairingCodes', 'unused pairing code', 'unused pairing codes'),
    ].join(' · ');
    codes.count.textContent = text('friendCodes', 'pending code', 'pending codes');
  }

  async function changeAccess(action, question, done) {
    if (!api || accessButtons.some(button => button.disabled) || !confirm(question)) return;
    const turn = generation;
    accessRevision++;
    for (const button of accessButtons) button.disabled = true;
    accessMessage.textContent = 'Working…';
    try {
      const data = await api(action, {});
      if (turn !== generation) return;
      if (!data?.access) throw new Error('Invalid result');
      showAccess(data.access);
      accessMessage.textContent = done;
    } catch {
      if (turn === generation) accessMessage.textContent = 'Couldn’t confirm the change. Refresh and check the counts before retrying.';
    } finally {
      if (turn === generation) {
        accessRevision++;
        for (const button of accessButtons) button.disabled = false;
      }
    }
  }

  browsers.button.onclick = () => changeAccess('ops-revoke-browsers',
    'Revoke all browser pairings, including this browser, cancel unused pairing codes and sign out every other session? Active Boof Drop links will still work. '
    + 'You stay signed in here until this session ends. After that, every browser needs a new pairing code from Jarvis.',
    'All browser pairings revoked and other sessions signed out. This browser must be paired again at the next sign-in.');
  codes.button.onclick = () => changeAccess('ops-cancel-codes',
    'Cancel all pending friend codes? Linked devices keep their access.',
    'Pending friend codes canceled. Linked devices were not changed.');

  const accessSection = node('details');
  const accessHeading = node('summary', 'Remote access');
  accessHeading.id = 'access-heading';
  accessSection.setAttribute('aria-labelledby', accessHeading.id);
  const accessPanel = node('div', '', 'panel ops-access');
  accessPanel.append(browsers.row, codes.row);
  accessSection.append(accessHeading, accessPanel, accessMessage);
  el('overview-controls').append(accessSection);

  function display(data) {
    const vps = data?.vps || {};
    el('ops-metrics').replaceChildren(...metrics(vps), capacity('Memory used', vps.memory), capacity('Disk used', vps.disk));
    const services = Array.isArray(data?.services) ? data.services.filter(s => s?.label) : [];
    const backups = data?.backups;
    el('ops-backup').textContent = validTime(backups?.lastRun)
      ? 'Last backup timer trigger · ' + date(backups.lastRun) : 'Backup timer trigger unavailable';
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
    const turn = generation, accessTurn = accessRevision;
    const message = el('ops-message');
    clearTimeout(staleTimer);
    message.textContent = 'Refreshing VPS information…';
    button.disabled = true;
    try {
      const data = await api('ops-overview', {});
      if (turn !== generation) return;
      if (!validTime(data?.sampledAt)) throw new Error('Missing sample time');
      display(data);
      // Counts read before or during a change may be out of date.
      if (accessTurn === accessRevision) showAccess(data.access);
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
      if (accessTurn === accessRevision) showAccess(null);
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
    for (const id of ['ops-checks', 'ops-services', 'ops-metrics', 'ops-message', 'ops-backup']) el(id).replaceChildren();
    showAccess(null);
    accessMessage.textContent = '';
    for (const button of [el('ops-refresh'), ...accessButtons]) button.disabled = false;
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
