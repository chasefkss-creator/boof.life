(() => {
  const status = document.getElementById('live-status');
  const lighthouse = document.getElementById('harbor');
  const { UPTIME_URL, fetchJson, validStatus, withCurrentStatus, summarize } = window.boofStatus;

  async function refreshStatus() {
    const [manual, automated] = await Promise.allSettled([
      fetchJson('/status.json'), fetchJson(UPTIME_URL)
    ]);
    if (manual.status !== 'fulfilled' || !validStatus(manual.value)) {
      status.textContent = 'Status unavailable';
      status.dataset.health = lighthouse.dataset.health = 'unknown';
      return;
    }
    const doc = manual.value;
    const services = doc.services.map(service => withCurrentStatus(service, automated.value));
    const [message, health] = summarize({ ...doc, services });
    status.textContent = message;
    status.dataset.health = health;
    const harbor = services.filter(service => service.id.startsWith('harbor-'));
    lighthouse.dataset.health = summarize({ ...doc, services: harbor,
      incidents: doc.incidents.filter(incident => harbor.some(service => incident.serviceId === service.id)) })[1];
  }

  async function page(path) {
    const response = await fetch(path, { signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error('Page unavailable');
    return new DOMParser().parseFromString(await response.text(), 'text/html');
  }

  async function showRelease() {
    const [downloads, releases] = await Promise.allSettled([page('/downloads/'), fetchJson(harborReleasesUrl)]);
    const fallback = downloads.value?.getElementById('game-harbor');
    const live = Array.isArray(releases.value) ? selectHarborBuilds(releases.value)[0] : null;
    const label = live && (!fallback || live.published >= Date.parse(fallback.dataset.published))
      ? live.label + (live.testing ? ' · In testing' : '')
      : fallback?.querySelector('[data-harbor="badge"]')?.textContent;
    if (label) document.getElementById('live-release').textContent = label;
  }

  async function showUpdate() {
    try {
      const doc = await page('/whats-new/');
      const article = doc.querySelector('main article.release[id]');
      const title = article?.querySelector('h2')?.textContent;
      if (!title) return;
      document.getElementById('live-update').textContent = title;
      document.getElementById('live-update-link').hash = article.id;
    } catch { /* The link still opens What’s New. */ }
  }

  refreshStatus();
  setInterval(() => { if (!document.hidden) refreshStatus(); }, 60_000);
  showRelease().catch(() => {});
  showUpdate();
})();
