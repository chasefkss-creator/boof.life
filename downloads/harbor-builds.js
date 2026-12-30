// Shared by the public Downloads page and the private release dashboard.
const harborRepository = 'chasefkss-creator/game-harbor';
const harborReleasesUrl = 'https://api.github.com/repos/' + harborRepository + '/releases?per_page=50';

function selectHarborBuilds(releases) {
  const base = 'https://github.com/' + harborRepository + '/releases/';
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
    builds.push({tag, windows, linux, sums, label, notes: base + 'tag/' + tag,
      testing: release.prerelease, published: Date.parse(release.published_at)});
  }
  return builds.filter(build => Number.isFinite(build.published)).sort((a, b) => b.published - a.published);
}
