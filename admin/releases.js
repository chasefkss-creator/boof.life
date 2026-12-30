(() => {
  'use strict';

  const el = id => document.getElementById(id);
  const set = (id, value) => { el(id).textContent = value; };
  const harborPage = 'https://boof.life/downloads/#game-harbor';
  const franklyPage = 'https://boof.life/#frankly';
  const platformLabel = {windows: 'Windows x64', linux: 'Linux x64', android: 'Android'};
  let api, session = 0, refreshId = 0, builds = [], franklyVersion = '';
  let companion, code, codeTimer, opened = false;
  const products = ['harbor', 'companion', 'frankly'];
  const reviewIds = {harbor: 0, companion: 0, frankly: 0};

  const tell = message => set('release-message', message);

  function nav(open) {
    el('friend-controls').hidden = open;
    el('release-controls').hidden = !open;
    el('friends-tab').setAttribute('aria-pressed', !open);
    el('releases-tab').setAttribute('aria-pressed', open);
    if (open && !opened) {
      opened = true;
      refresh();
    }
  }

  function clearCode() {
    clearTimeout(codeTimer);
    code = undefined;
    set('frankly-code', '');
    set('frankly-expires', '');
    el('frankly-grant').hidden = true;
  }

  function close() {
    session++;
    refreshId++;
    api = undefined;
    opened = false;
    builds = [];
    companion = undefined;
    franklyVersion = '';
    clearCode();
    el('draft-text').value = '';
    el('harbor-builds').hidden = true;
    el('companion-build').hidden = true;
    el('release-build').replaceChildren();
    for (const id of ['release-asset', 'release-notes', 'release-sums', 'companion-asset', 'companion-notes', 'companion-sums']) {
      el(id).removeAttribute('href');
    }
    for (const product of products) {
      reviewIds[product]++;
      el(product + '-tested').disabled = true;
      el(product + '-tested').checked = false;
      set(product + '-reviewed', '');
      set(product + '-check', '');
      set(product + '-current', '');
    }
    el('issue-frankly').disabled = true;
    el('release-refresh').disabled = false;
    nav(false);
    tell('');
  }

  function connect(send) {
    close();
    api = send;
  }

  function selected() {
    return builds.find(build => build.tag === el('release-build').value);
  }

  function choice(product) {
    if (product === 'companion') {
      return {product: 'harbor', version: companion?.reviewKey, target: 'android'};
    }
    return product === 'frankly'
      ? {product, version: franklyVersion, target: 'android'}
      : {product, version: selected()?.tag, target: el('release-platform').value};
  }

  async function review(product, saving = false) {
    const fields = choice(product);
    const input = el(product + '-tested');
    const stamp = ++reviewIds[product];
    input.disabled = true;
    if (!saving) input.checked = false;
    set(product + '-reviewed', '');
    if (!fields.version || !api) return;
    try {
      const result = saving
        ? await api('release-review', {...fields, tested: input.checked})
        : await api('release-reviewed', fields);
      if (stamp !== reviewIds[product]) return;
      input.checked = Boolean(result.testedAt);
      set(product + '-reviewed', result.testedAt
        ? 'Test recorded ' + new Date(result.testedAt * 1000).toLocaleString() : '');
      input.disabled = false;
    } catch {
      if (stamp !== reviewIds[product]) return;
      if (saving) {
        tell('Couldn’t confirm the saved test result.');
        review(product);
      } else {
        set(product + '-reviewed', 'Couldn’t load the device test record.');
      }
    }
  }

  function renderHarbor() {
    const build = selected();
    const platform = el('release-platform').value;
    el('harbor-builds').hidden = !build;
    set('harbor-check', '');
    if (!build) return;
    el('release-asset').href = build[platform];
    el('release-notes').href = build.notes;
    el('release-sums').href = build.sums;
    review('harbor');
  }

  function readCompanion(href) {
    const prefix = 'https://github.com/' + harborRepository + '/releases/';
    if (!href?.startsWith(prefix)) return undefined;
    const match = /^download\/([a-z0-9][a-z0-9._-]{0,74})\/(Game-Harbor-Android-Preview-([0-9]{1,9})\.apk)$/i
      .exec(href.slice(prefix.length));
    if (!match) return undefined;
    const [, tag, filename, preview] = match;
    return {
      apk: href, filename, tag, label: 'Preview ' + preview,
      reviewKey: tag + '-android-' + preview,
      notes: prefix + 'tag/' + tag,
      sums: prefix + 'download/' + tag + '/SHA256SUMS'
    };
  }

  function renderCompanion() {
    el('companion-build').hidden = !companion;
    set('companion-check', '');
    set('companion-current', companion ? 'Downloads page: ' + companion.label : 'Couldn’t find the public Android APK.');
    if (!companion) return;
    el('companion-asset').href = companion.apk;
    el('companion-notes').href = companion.notes;
    el('companion-sums').href = companion.sums;
    review('companion');
  }

  async function publicDownloads() {
    const response = await fetch('/downloads/', {cache: 'no-store', signal: AbortSignal.timeout(6000)});
    if (!response.ok) throw new Error('Couldn’t read the Downloads page.');
    const page = new DOMParser().parseFromString(await response.text(), 'text/html');
    const panel = page.querySelector('#game-harbor');
    const href = field => panel?.querySelector('[data-harbor="' + field + '"]')?.getAttribute('href');
    const tag = href('notes')?.split('/').at(-1);
    const published = panel?.dataset.published;
    const files = ['windows', 'linux', 'sums'].map(field => href(field)).filter(Boolean);
    const desktop = selectHarborBuilds([{tag_name: tag, published_at: published, prerelease: /In testing/i.test(
      panel?.querySelector('[data-harbor="badge"]')?.textContent || ''
    ), assets: files.map(url => ({state: 'uploaded', size: 1, name: url.split('/').at(-1), browser_download_url: url}))}])[0];
    return {desktop, android: readCompanion(href('companion'))};
  }

  async function liveBuilds() {
    const response = await fetch(harborReleasesUrl, {
      credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(6000)
    });
    if (!response.ok) throw new Error('Couldn’t read GitHub releases.');
    return selectHarborBuilds(await response.json());
  }

  async function refresh() {
    if (!api) return;
    const turn = ++refreshId;
    el('release-refresh').disabled = true;
    el('issue-frankly').disabled = true;
    tell('Checking release sources…');
    const [metadata, fallback, android] = await Promise.allSettled([
      liveBuilds(), publicDownloads(), api('release-info', {})
    ]);
    if (turn !== refreshId) return;
    const published = metadata.status === 'fulfilled' ? metadata.value : [];
    const downloads = fallback.status === 'fulfilled' ? fallback.value : {};
    const backup = downloads.desktop;
    const live = published[0] && (!backup || published[0].published >= backup.published);
    const current = live ? published[0] : backup;
    builds = current ? [current, ...published.filter(row => row.tag !== current.tag)] : [];
    el('release-build').replaceChildren(...builds.map((build, index) => {
      const title = build.label + (build.testing ? ' · In testing' : '')
        + (index === 0 ? ' · Downloads page' : '');
      return new Option(title, build.tag);
    }));
    set('harbor-current', current
      ? 'Downloads page: ' + current.label + (current.testing ? ' · In testing' : '') + (live ? '' : ' · Site fallback')
      : 'Couldn’t find the public desktop build.');
    renderHarbor();
    companion = downloads.android;
    renderCompanion();
    franklyVersion = android.status === 'fulfilled' ? android.value.version : '';
    set('frankly-current', franklyVersion
      ? 'Android installer: ' + franklyVersion : 'Couldn’t verify the Android installer version.');
    el('issue-frankly').disabled = !franklyVersion;
    review('frankly');
    el('release-refresh').disabled = false;
    tell('');
  }

  async function check(product) {
    if (!api) return;
    const button = el('check-' + product);
    const fields = choice(product);
    const selection = fields.version;
    if (product !== 'frankly' && !selection) return;
    if (product === 'companion') {
      fields.version = companion.tag;
      fields.filename = companion.filename;
    } else if (product === 'harbor') {
      fields.filename = new URL(selected()[fields.target]).pathname.split('/').at(-1);
    }
    const turn = session;
    button.disabled = true;
    set(product + '-check', 'Checking…');
    try {
      const result = await api('release-check', fields);
      const current = choice(product);
      if (turn !== session || current.version !== selection || current.target !== fields.target) return;
      const success = product === 'frankly'
        ? 'Android code entry responded.'
        : platformLabel[fields.target] + ' installer responded.';
      set(product + '-check', result.passed ? success : 'The download endpoint returned an unexpected result.');
    } catch {
      if (turn === session) set(product + '-check', 'Couldn’t verify the download endpoint.');
    } finally {
      button.disabled = false;
    }
  }

  async function issue() {
    if (!api || !franklyVersion || !confirm('Create a new code and replace any unused Frankly download code?')) return;
    const turn = session;
    const button = el('issue-frankly');
    button.disabled = true;
    clearCode();
    try {
      const grant = await api('release-issue', {});
      if (turn !== session) return;
      code = grant;
      set('frankly-code', code.code.match(/.{4}/g).join(' '));
      set('frankly-expires', 'Expires at ' + new Date(code.expires * 1000).toLocaleTimeString());
      el('frankly-grant').hidden = false;
      codeTimer = setTimeout(clearCode, Math.max(0, code.expires * 1000 - Date.now()));
    } catch {
      if (turn === session) tell('Couldn’t confirm the Frankly code. Try again shortly.');
    } finally {
      if (turn === session) button.disabled = false;
    }
  }

  async function copy(text, success) {
    if (!api || !text) return;
    try {
      await navigator.clipboard.writeText(text);
      tell(success);
    } catch {
      tell('Your browser blocked clipboard access.');
    }
  }

  el('friends-tab').onclick = () => nav(false);
  el('releases-tab').onclick = () => nav(true);
  el('release-refresh').onclick = refresh;
  el('release-build').onchange = renderHarbor;
  el('release-platform').onchange = renderHarbor;
  for (const product of products) {
    el('check-' + product).onclick = () => check(product);
    el(product + '-tested').onchange = () => review(product, true);
  }
  el('issue-frankly').onclick = issue;
  el('copy-frankly').onclick = () => {
    if (!code || Date.now() >= code.expires * 1000) return clearCode();
    copy('Open ' + franklyPage + ' on Android and enter ' + el('frankly-code').textContent
      + ' to download Frankly. The code works once and expires at '
      + new Date(code.expires * 1000).toLocaleTimeString() + '.', 'Frankly download invite copied.');
  };
  el('copy-companion').onclick = () => copy(companion?.apk, 'Android APK link copied.');
  el('copy-harbor').onclick = () => copy(selected()?.[el('release-platform').value], 'Installer link copied.');
  el('copy-draft').onclick = () => {
    const product = el('draft-product').value;
    const build = selected();
    const version = product === 'harbor'
      ? (build ? build.label + (build.testing ? ' · In testing' : '') : '')
      : (product === 'companion' ? companion?.label : franklyVersion);
    const notes = el('draft-text').value.trim();
    if (!notes || !version) {
      return tell('Select an available build and enter what changed.');
    }
    const name = {harbor: 'Game Harbor', companion: 'Game Harbor Android Companion', frankly: 'Frankly'}[product];
    const link = product === 'frankly' ? 'https://boof.life/downloads/#frankly' : harborPage;
    copy(name + ' ' + version + '\n\n' + notes + '\n\n' + link, 'What’s New draft copied.');
  };
  window.boofReleases = {connect, close};
})();
