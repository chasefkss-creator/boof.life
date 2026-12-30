(() => {
  'use strict';
  const root = document.getElementById('control-controls');
  if (!root) return;
  const SAMPLES = 60, METRIC_DELAY = 3000, STATE_DELAY = 10000;
  const names = {
    'frankly-chat': 'Frankly chat', 'game-harbor': 'Game Harbor community',
    'game-harbor-public': 'Game Harbor public', 'household-snapshot': 'Household backup',
  };
  const badges = {
    active: 'operational', failed: 'outage', inactive: 'degraded',
    activating: 'maintenance', deactivating: 'maintenance', reloading: 'maintenance',
  };
  // `session` changes at sign-in and sign-out, `view` whenever the tab opens or hides.
  let api, session = 0, view = 0, visible = false, metricTimer, stateTimer, previous, stateTurn = 0, logTurn = 0;
  let changing = false;

  const validTime = seconds => Number.isFinite(seconds) && seconds > 0 && seconds <= 8.64e12;
  const date = seconds => validTime(seconds) ? new Date(seconds * 1000).toLocaleString() : 'Time unavailable';

  function node(tag, text, className) {
    const element = document.createElement(tag);
    if (text) element.textContent = text;
    if (className) element.className = className;
    return element;
  }
  function action(label, run) {
    const button = node('button', label);
    button.type = 'button';
    button.onclick = run;
    return button;
  }
  function row(title, ...controls) {
    const item = node('article', '', 'row control-wide');
    const info = node('div'), detail = node('small');
    info.append(node('strong', title), detail);
    item.append(info, ...controls);
    return {item, detail};
  }
  function section(title, ...content) {
    const part = node('section');
    part.append(node('h3', title), ...content);
    return part;
  }
  function select(label, options) {
    const input = node('select');
    input.setAttribute('aria-label', label);
    for (const [value, text] of options) input.append(new Option(text, value));
    return input;
  }
  function status() {
    const element = node('p');
    element.setAttribute('role', 'status');
    return element;
  }

  function graph(label, lines, format, fixed) {
    const NS = 'http://www.w3.org/2000/svg';
    const card = node('div', '', 'panel control-graph');
    const value = node('strong'), svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 100 100');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('aria-hidden', 'true');
    const paths = Array.from({length: lines}, () => svg.appendChild(document.createElementNS(NS, 'path')));
    card.append(node('small', label), value, svg);
    let samples = [];
    function draw() {
      const top = fixed || Math.max(1024, ...samples.flat().filter(Number.isFinite)) * 1.1;
      paths.forEach((path, line) => {
        let points = '', joined = false;
        samples.forEach((sample, index) => {
          const reading = sample?.[line];
          if (!Number.isFinite(reading)) { joined = false; return; }
          const x = 100 * (SAMPLES - samples.length + index) / (SAMPLES - 1);
          points += (joined ? 'L' : 'M') + x.toFixed(2) + ' ' + (98 - 96 * reading / top).toFixed(2);
          joined = true;
        });
        path.setAttribute('d', points);
      });
    }
    return {
      card,
      add(sample, waiting) {
        samples = [...samples, sample].slice(-SAMPLES);
        value.textContent = sample ? format(sample) : waiting ? 'Measuring…' : 'Unavailable';
        draw();
      },
      clear() { samples = []; value.textContent = '—'; draw(); },
    };
  }

  const percent = ([value]) => value.toFixed(value < 10 ? 1 : 0) + '%';
  const rate = value => value < 1e6 ? (value / 1e3).toFixed(1) + ' kB/s' : (value / 1e6).toFixed(1) + ' MB/s';
  const graphs = {
    cpu: graph('CPU', 1, percent, 100),
    memory: graph('Memory used', 1, percent, 100),
    disk: graph('Disk space used', 1, percent, 100),
    network: graph('Network · ↓ solid, ↑ dashed', 2, ([down, up]) => '↓ ' + rate(down) + ' · ↑ ' + rate(up)),
  };
  const usage = reading => {
    const value = 100 * reading?.used / reading?.total;
    return value >= 0 && value <= 100 ? [value] : null;
  };
  function display(data) {
    const seconds = data.clock - previous?.clock;
    const waiting = !(seconds > 0);
    let cpu = null, network = null;
    if (!waiting && data.cpu && previous.cpu) {
      const total = data.cpu.total - previous.cpu.total, busy = data.cpu.busy - previous.cpu.busy;
      if (total > 0 && busy >= 0) cpu = [Math.min(100, 100 * busy / total)];
    }
    if (!waiting && data.network && previous.network) {
      const rates = ['received', 'sent'].map(key => (data.network[key] - previous.network[key]) / seconds);
      if (rates.every(value => value >= 0)) network = rates;
    }
    graphs.cpu.add(cpu, waiting && data.cpu);
    graphs.network.add(network, waiting && data.network);
    graphs.memory.add(usage(data.memory));
    graphs.disk.add(usage(data.disk));
    previous = data;
  }

  const metricMessage = status(), message = status(), logMessage = status();
  const changes = [];
  const change = (label, run) => {
    const button = action(label, run);
    changes.push(button);
    return button;
  };

  const services = Object.fromEntries(['frankly-chat', 'game-harbor', 'game-harbor-public'].map(id => {
    const badge = node('span', 'unknown', 'badge');
    return [id, {...row(names[id], badge, change('Restart', () => apply('control-restart',
      {service: id, confirm: 'restart:' + id},
      'Restart ' + names[id] + '? Connected people may be disconnected.',
      names[id] + ' restart requested. Watch its state below.'))), badge}];
  }));

  const length = select('Maintenance length',
    [[15, '15 minutes'], [30, '30 minutes'], [60, '1 hour'], [120, '2 hours'], [240, '4 hours']]);
  const endButton = change('End now', () => apply('control-maintenance', {minutes: 0, confirm: 'maintenance:0'},
    'End maintenance and resume alert notifications?', 'Maintenance ended.'));
  const maintenance = row('Maintenance mode', length, change('Start', () => {
    const minutes = Number(length.value);
    apply('control-maintenance', {minutes, confirm: 'maintenance:' + minutes},
      'Pause alert notifications for ' + length.selectedOptions[0].text + '? Real outages will not notify your phone during this time. Access alerts still will.',
      'Maintenance started.');
  }), endButton);

  const backup = row('Household backup', change('Back up now', () => apply('control-backup', {confirm: 'backup'},
    'Start the household backup now?', 'Backup requested. Its result will appear in the history.')));
  const history = node('div', '', 'control-scroll');

  const source = select('Service', Object.entries(names));
  const logs = node('div', '', 'panel control-list control-scroll');
  const logButton = action('Load events', loadLogs);
  source.onchange = loadLogs;
  const audit = node('div', '', 'panel control-list control-scroll');

  function entry(title, detail, ok) {
    const item = node('article');
    const heading = node('strong', title);
    if (ok === false) heading.dataset.status = 'outage';
    item.append(heading, node('small', detail));
    return item;
  }
  function fill(target, items, make, empty) {
    target.replaceChildren(...(Array.isArray(items)
      ? items.length ? items.map(make) : [node('article', empty)]
      : [node('article', 'Unavailable.')]));
  }

  function showState(data) {
    for (const [id, item] of Object.entries(services)) {
      const reading = data?.services?.find(service => service.id === id);
      const state = Object.hasOwn(badges, reading?.state) ? reading.state : 'unknown';
      item.badge.textContent = state;
      item.badge.dataset.status = badges[state] || 'unknown';
      item.detail.textContent = [reading?.detail, state === 'active' && validTime(reading.since)
        ? 'since ' + date(reading.since) : ''].filter(Boolean).join(' · ');
    }
    const expiry = data?.maintenance;
    maintenance.detail.textContent = !data ? 'State unavailable'
      : validTime(expiry) ? 'On · all but access alerts paused until ' + date(expiry) : 'Off · notifications are not paused';
    endButton.hidden = !validTime(expiry);
    const job = data?.backup;
    backup.detail.textContent = [
      job?.running === true ? 'Running now' : job?.running === false ? 'Not running' : 'State unavailable',
      validTime(job?.next) ? 'Next run ' + date(job.next) : '',
    ].filter(Boolean).join(' · ');
    fill(history, job?.history, run => entry(run.ok ? 'Completed' : 'Failed',
      [date(run.time), run.detail].filter(Boolean).join(' · '), run.ok), 'No finished runs in the system journal.');
    fill(audit, data?.audit, item => entry(
      [item.action, names[item.target] || item.target, item.outcome].filter(Boolean).join(' · '),
      date(item.time) + ' · session ' + item.actor, item.outcome === 'accepted'), 'No changes recorded yet.');
  }

  async function pollMetrics() {
    clearTimeout(metricTimer);
    if (!api || !visible) return;
    const turn = view;
    try {
      const data = await api('control-metrics', {});
      if (turn !== view) return;
      if (!Number.isFinite(data?.clock)) throw new Error('Invalid sample');
      display(data);
      metricMessage.textContent = 'Live while this tab is open · last 3 minutes';
    } catch {
      if (turn !== view) return;
      previous = undefined;
      for (const item of Object.values(graphs)) item.add(null);
      metricMessage.textContent = 'Live readings unavailable. Retrying…';
    }
    metricTimer = setTimeout(pollMetrics, METRIC_DELAY);
  }

  async function pollState() {
    clearTimeout(stateTimer);
    if (!api || !visible) return;
    const turn = view, request = ++stateTurn;
    const current = () => turn === view && request === stateTurn;
    try {
      const data = await api('control-state', {});
      if (!current()) return;
      showState(data);
    } catch {
      if (!current()) return;
      showState(null);
    }
    stateTimer = setTimeout(pollState, STATE_DELAY);
  }

  async function apply(name, fields, question, done) {
    if (!api || changing || !confirm(question)) return;
    const turn = session;
    changing = true;
    for (const button of changes) button.disabled = true;
    message.textContent = 'Working…';
    try {
      const data = await api(name, fields);
      if (turn !== session) return;
      if (data?.accepted !== true) throw new Error('The change was not confirmed.');
      message.textContent = done;
    } catch (error) {
      if (turn !== session) return;
      message.textContent = error instanceof TypeError || error.name === 'TimeoutError'
        ? 'Couldn’t confirm the change. Check the current state before retrying.' : error.message;
    } finally {
      if (turn === session) {
        changing = false;
        for (const button of changes) button.disabled = false;
        pollState();
      }
    }
  }

  async function loadLogs() {
    if (!api) return;
    const turn = session, request = ++logTurn, service = source.value;
    const current = () => turn === session && request === logTurn;
    logMessage.textContent = 'Loading events…';
    logs.replaceChildren();
    try {
      const data = await api('control-logs', {service});
      if (!current()) return;
      if (data?.service !== service) throw new Error('Invalid events');
      fill(logs, data.events, item => entry(item.event,
        [date(item.time), item.detail].filter(Boolean).join(' · '), item.ok), 'No recent events.');
      logMessage.textContent = names[service] + ' · newest first';
    } catch {
      if (current()) logMessage.textContent = 'Events unavailable. Try again shortly.';
    }
  }

  function start() {
    view++;
    previous = undefined;
    pollMetrics();
    pollState();
  }
  function stop() {
    view++;
    clearTimeout(metricTimer);
    clearTimeout(stateTimer);
  }
  function open() {
    if (!api) return;
    visible = true;
    if (!document.hidden) start();
  }
  function hide() {
    visible = false;
    stop();
  }
  function close() {
    hide();
    session++;
    api = undefined;
    changing = false;
    for (const button of changes) button.disabled = false;
    for (const item of Object.values(graphs)) item.clear();
    for (const element of [message, metricMessage, logMessage, logs]) element.replaceChildren();
    showState(null);
  }
  function connect(send) {
    close();
    api = send;
  }
  document.addEventListener('visibilitychange', () => {
    if (visible) document.hidden ? stop() : start();
  });

  const graphGrid = node('div', '', 'control-graphs');
  graphGrid.append(...Object.values(graphs).map(item => item.card));
  const servicePanel = node('div', '', 'panel control-list');
  servicePanel.append(...Object.values(services).map(item => item.item), maintenance.item);
  const backupPanel = node('div', '', 'panel control-list');
  backupPanel.append(backup.item, history);
  const logActions = node('div', '', 'actions control-list');
  logActions.append(source, logButton);
  root.replaceChildren(
    node('h2', 'VPS Control Center'), metricMessage, graphGrid,
    section('Services and maintenance', message, servicePanel),
    section('Backups', backupPanel),
    section('Service events', node('p', 'Start, stop and failure events from systemd. App log text is never shown.'),
      logActions, logMessage, logs),
    section('Recent changes', audit),
  );
  close();
  window.boofControl = {connect, open, close, hide};
})();
