// Keep the static download links usable if GitHub is slow, offline, or rate-limited.
(async () => {
  const panel = document.getElementById('game-harbor');
  if (!panel) return;
  const repo = 'chasefkss-creator/game-harbor';
  const base = 'https://github.com/' + repo + '/releases/';
  const field = name => panel.querySelector('[data-harbor="' + name + '"]');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const response = await fetch('https://api.github.com/repos/' + repo + '/releases?per_page=50', {
      credentials: 'omit', referrerPolicy: 'no-referrer', signal: controller.signal
    });
    if (!response.ok) return;
    const releases = await response.json();
    const builds = [];
    for (const release of releases) {
      if (release.draft || !release.published_at || !Array.isArray(release.assets)) continue;
      const tag = release.tag_name;
      if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(tag)) continue;
      const files = release.assets.filter(a => a.state === 'uploaded' && a.size > 0 &&
        a.browser_download_url === base + 'download/' + tag + '/' + a.name);
      const file = pattern => files.find(a => pattern.test(a.name))?.browser_download_url;
      const windows = file(/^Game-Harbor-Lighthouse-(?:Preview-\d+-)?Setup-x64\.exe$/i);
      const linux = file(/^Game-Harbor-Lighthouse-(?:Preview-\d+-)?linux-x64\.zip$/i);
      const sums = file(/^SHA256SUMS$/);
      if (!windows || !linux || !sums) continue;
      const preview = tag.match(/preview[.-](\d+)$/i);
      const label = preview ? 'Preview ' + preview[1] : tag;
      builds.push({windows, linux, sums, label, notes: base + 'tag/' + tag,
        testing: release.prerelease, published: Date.parse(release.published_at)});
    }
    builds.sort((a, b) => b.published - a.published);
    const [current, previous] = builds;
    if (!current || current.published < Date.parse(panel.dataset.published)) return;
    for (const name of ['windows', 'linux', 'notes', 'sums']) field(name).href = current[name];
    field('badge').textContent = 'Lighthouse ' + current.label + (current.testing ? ' · In testing' : '');
    field('notes').textContent = current.label + ' release notes';
    field('sums').textContent = current.label + ' checksums';
    if (previous) {
      field('previous').href = previous.notes;
      field('previous').textContent = previous.label + ' for Windows and Linux';
    }
  } catch {
    // A failed update must leave the bundled links available.
  } finally {
    clearTimeout(timer);
  }
})();
