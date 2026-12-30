// Keep the static download links usable if GitHub is slow, offline, or rate-limited.
(async () => {
  const panel = document.getElementById('game-harbor');
  if (!panel) return;
  const field = name => panel.querySelector('[data-harbor="' + name + '"]');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const response = await fetch(harborReleasesUrl, {
      credentials: 'omit', referrerPolicy: 'no-referrer', signal: controller.signal
    });
    if (!response.ok) return;
    const releases = await response.json();
    const builds = selectHarborBuilds(releases);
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
