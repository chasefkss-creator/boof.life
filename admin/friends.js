(() => {
  'use strict';
  const el = id => document.getElementById(id);
  if (['127.0.0.1','localhost'].includes(location.hostname)) {
    el('local').hidden = false;
    return;
  }
  if (location.origin !== 'https://boof.life' || window.top !== window.self) return;
  el('friends').hidden = false;
  const key = 'boof-admin-browser';
  let session = '', busy = false, expiry, current, timeout, generation = 0;
  const tell = message => { el('message').textContent = message; };
  function pairing(show) {
    el('pairhelp').hidden = el('pairfield').hidden = !show;
    el('pair').required = show;
    el('again').hidden = show;
  }
  el('again').onclick = () => pairing(true);
  pairing(!localStorage.getItem(key));
  function clearCode() {
    clearTimeout(timeout);
    current = null;
    el('digits').textContent = el('until').textContent = '';
    el('result').hidden = true;
  }
  const picker = el('admin-section');
  function navigate(section) {
    if (!session || el('manage').hidden) return;
    picker.value = section;
    for (const option of picker.options) {
      el(option.value).hidden = option.value !== section;
    }
    if (section === 'release-controls') window.boofReleases?.open();
    if (section === 'control-controls') window.boofControl?.open();
    else window.boofControl?.hide();
    if (section === 'alerts-controls') window.boofAlerts?.open();
    if (section === 'feedback-controls') window.boofFeedback?.open();
    if (section === 'drop-controls') window.boofDrop.open();
    if (section === 'friend-controls') run('list');
  }
  picker.onchange = () => navigate(picker.value);
  function shortcut(section) {
    navigate(section);
    picker.focus();
    picker.scrollIntoView({block:'nearest'});
  }
  for (const button of document.querySelectorAll('.quick-access button')) {
    button.onclick = () => shortcut(button.getAttribute('aria-controls'));
  }
  el('ops-friends').onclick = () => shortcut('friend-controls');
  el('ops-releases').onclick = () => shortcut('release-controls');
  function closePanels() {
    window.boofFeedback?.close();
    window.boofRoadmap?.close();
    window.boofAlerts?.close();
    window.boofControl?.close();
    window.boofDrop?.close();
    window.boofOverview?.close();
    window.boofReleases?.close();
    generation++;
    el('manage').hidden = true;
  }
  function lock() {
    closePanels();
    clearTimeout(expiry);
    clearCode();
    session = '';
    el('invite').reset();
    el('signin').reset();
    el('signin').hidden = false;
    el('devices').replaceChildren();
    pairing(!localStorage.getItem(key));
    tell('');
  }
  window.addEventListener('pagehide', lock);
  function render(rows) {
    const list = el('devices');
    list.replaceChildren();
    const active = rows.filter(row => row.active);
    if (!active.some(row => row.pending && row.id === current?.id)) clearCode();
    if (!active.length) {
      const empty = document.createElement('article');
      empty.textContent = 'No pending codes or linked devices.';
      list.append(empty);
    }
    for (const row of active) {
      const item = document.createElement('article');
      item.className = 'row';
      const name = document.createElement('div');
      name.textContent = row.label;
      const detail = document.createElement('small');
      detail.textContent = row.pending ? 'Pending · expires ' + new Date(row.expires*1000).toLocaleTimeString()
        : 'Linked · invited ' + new Date(row.created*1000).toLocaleDateString();
      name.append(detail);
      const button = document.createElement('button');
      button.textContent = row.pending ? 'Cancel code' : 'Revoke access';
      button.onclick = () => {
        if (confirm(button.textContent + ' for ' + row.label + '?')) run('revoke',{id:row.id});
      };
      item.append(name,button);
      list.append(item);
    }
  }
  function request(action, fields={}) {
    return fetch('https://house.polecat-arctic.ts.net/boof-access/panel',{
      method:'POST', headers:{'Content-Type':'application/json'}, credentials:'omit', redirect:'error',
      body:JSON.stringify({session,action,...fields}), signal:AbortSignal.timeout(15000)
    });
  }
  async function run(action, fields={}) {
    if (busy && action !== "logout") return;
    if (action === 'logout') closePanels();
    busy = true;
    const turn = generation;
    tell('Working…');
    try {
      const response = await request(action, fields);
      const data = await response.json();
      if (generation !== turn) return;
      if (response.status === 401) {
        lock();
        return tell(action === 'login' ? 'Check your password. If pairing expired, pair again through Jarvis.' : 'Session expired. Sign in again.');
      }
      if (response.status === 429) return tell('Too many attempts. Try again in 15 minutes.');
      if (!response.ok) return tell('Request failed. Refresh and check the device list.');
      tell('');
      if (action === 'logout') return;
      if (action === 'login') {
        if (data.browser) localStorage.setItem(key,data.browser);
        if (!data.session) return tell('Sign-in failed. Please try again.');
        session = data.session;
        expiry = setTimeout(lock,900000);
        el('signin').hidden = true;
        el('manage').hidden = false;
        const send = async (action, fields) => {
          const currentGeneration = generation;
          const result = await request(action, fields);
          if (currentGeneration !== generation) throw new Error('Session ended.');
          if (result.status === 401) {
            lock();
            tell('Session expired. Sign in again.');
            throw new Error('Session expired.');
          }
          const output = await result.json();
          if (currentGeneration !== generation) throw new Error('Session ended.');
          if (!result.ok) throw new Error(output.error || 'Request failed.');
          if (action === 'ops-revoke-browsers') localStorage.removeItem(key);
          if (action === 'ops-cancel-codes') clearCode();
          return output;
        };
        window.boofDrop.connect(send, async (file, kind, signal) => {
          const result = await fetch('https://house.polecat-arctic.ts.net/boof-access/drop', {
            method: 'POST', credentials: 'omit', redirect: 'error', signal,
            headers: {'Content-Type': 'application/octet-stream', Authorization: 'Bearer ' + session,
              'X-Drop-Name': encodeURIComponent(file.name), 'X-Drop-Kind': kind}, body: file
          });
          const data = await result.json();
          if (!result.ok) throw new Error(data.error || 'Upload failed.');
          return data.key;
        }, async (key, signal) => {
          const currentGeneration = generation;
          const result = await fetch('https://house.polecat-arctic.ts.net/boof-access/drop', {
            method: 'POST', credentials: 'omit', redirect: 'error', signal,
            headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + session},
            body: JSON.stringify({action: 'admin-download', key})
          });
          if (result.status === 401 && currentGeneration === generation) {
            lock();
            tell('Session expired. Sign in again.');
          }
          if (!result.ok) throw new Error((await result.json()).error || 'Download failed.');
          return result.blob();
        });
        window.boofReleases?.connect(send);
        window.boofControl?.connect(send);
        window.boofAlerts?.connect(send);
        window.boofFeedback?.connect(send);
        window.boofRoadmap?.connect(send);
        navigate('overview-controls');
        window.boofOverview?.connect(send);
        return;
      }
      if (action === 'issue') {
        clearCode();
        current = data;
        el('device').value = '';
        el('digits').textContent = data.code;
        el('until').textContent = 'Expires ' + new Date(data.expires*1000).toLocaleTimeString();
        el('result').hidden = false;
        timeout = setTimeout(() => { clearCode(); run('list'); },data.expires*1000-Date.now());
      }
      render(data.devices);
    } catch {
      if (turn === generation) tell('Couldn’t confirm the request. Check your connection and try refreshing.');
    } finally {
      if (action === "logout") lock();
      busy = false;
    }
  }
  el('signin').onsubmit = event => {
    event.preventDefault();
    const fields = {password:el('password').value, pair:el('pair').value, browser:localStorage.getItem(key)};
    el('signin').reset();
    run('login',fields);
  };
  el('invite').onsubmit = event => {
    event.preventDefault();
    run('issue',{label:el('device').value.trim()});
  };
  el('reload').onclick = () => run('list');
  el('exit').onclick = () => run('logout');
  el('copy').onclick = async () => {
    if (!current || Date.now() >= current.expires*1000) return clearCode();
    try {
      await navigator.clipboard.writeText('Download BoofBox Mobile at https://boof.life/downloads/#boofbox and open Profile → TorBox → Enter friend code. On TV, open Settings → Integrations → Connected Services. Enter ' + current.code + ' within 10 minutes of issue.');
      tell('Invite copied.');
    } catch { tell('Select the four digits to copy them.'); }
  };
})();
