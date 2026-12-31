(() => {
  const input = document.getElementById('site-query');
  const status = document.getElementById('search-status');
  const results = document.getElementById('search-results');
  const pages = [
    '/downloads/', '/support/', '/whats-new/', '/roadmap/', '/gallery/', '/about/', '/status/',
  ];
  const normalize = text => text.normalize('NFKD').replace(/\p{M}/gu, '')
    .toLowerCase().replace(/[’']/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const compact = text => text.replace(/\s+/g, ' ').trim();
  const query = (new URLSearchParams(location.search).get('q') || '').slice(0, 100).trim();
  input.value = query;
  const terms = [...new Set(normalize(query).split(' ').filter(Boolean))];
  if (!terms.length) {
    if (query) status.textContent = 'Enter an app, platform, or topic to search.';
    return;
  }

  async function entries(path) {
    const response = await fetch(path, { signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error('Page unavailable');
    const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
    const main = doc.querySelector('main');
    const pageTitle = doc.querySelector('meta[property="og:title"]')?.content.replace(/ · boof[.]life$/, '');
    if (!main || !pageTitle) throw new Error('Page title unavailable');
    const description = doc.querySelector('meta[name="description"]')?.content ?? '';
    const sections = Array.from(main.querySelectorAll('section[id], article[id]'))
      .filter(section => section.querySelector('h2, h3'));
    const pageEntry = { title: pageTitle, pageTitle, path, snippets: [description],
      text: description + ' ' + (main.querySelector('.page-heading p')?.textContent ?? '') };
    if (path === '/status/') {
      try {
        const statusResponse = await fetch('/status.json', { signal: AbortSignal.timeout(3000) });
        if (statusResponse.ok) {
          const data = await statusResponse.json();
          if (Array.isArray(data.services)) {
            pageEntry.text += ' ' + data.services.map(service => service?.name ?? '').join(' ');
          }
        }
      } catch { /* Keep the status page in the index even if service data is unavailable. */ }
    }
    return [pageEntry, ...sections.map(section => {
      const title = compact(section.querySelector('h2, h3').textContent);
      const snippets = Array.from(section.querySelectorAll('p, li, summary, figcaption'))
        .map(node => compact(node.textContent)).filter(Boolean);
      const text = compact(section.textContent);
      return { title, pageTitle, path: path + '#' + encodeURIComponent(section.id), snippets, text };
    })];
  }

  function score(entry) {
    const title = normalize(entry.title);
    const content = normalize(entry.text + ' ' + entry.pageTitle);
    if (!terms.every(term => content.includes(term))) return 0;
    return 1 + terms.filter(term => title.includes(term)).length * 3
      + (title.includes(normalize(query)) ? 8 : 0);
  }

  function render(entry) {
    const article = document.createElement('article');
    article.className = 'panel';
    const title = document.createElement('h2');
    const link = document.createElement('a');
    link.href = entry.path;
    link.textContent = entry.title;
    title.append(link);
    const description = document.createElement('p');
    const snippet = entry.snippets.find(text => terms.some(term => normalize(text).includes(term)))
      || entry.snippets[0] || '';
    description.textContent = snippet.length > 200 ? snippet.slice(0, 197).trimEnd() + '…' : snippet;
    const page = document.createElement('p');
    page.className = 'tag';
    page.textContent = entry.pageTitle;
    article.append(title);
    if (entry.title !== entry.pageTitle) article.append(page);
    if (snippet) article.append(description);
    return article;
  }

  async function search() {
    status.textContent = 'Searching…';
    const responses = await Promise.allSettled(pages.map(entries));
    const failed = responses.filter(result => result.status === 'rejected').length;
    const matches = responses.flatMap(result => result.value ?? [])
      .map(entry => ({ entry, score: score(entry) })).filter(match => match.score > 0)
      .sort((a, b) => b.score - a.score);
    const shown = matches.slice(0, 24);
    results.replaceChildren(...shown.map(match => render(match.entry)));
    const count = matches.length;
    status.textContent = failed === pages.length ? 'Search is unavailable. Try again shortly.'
      : (count ? (count > shown.length ? `Showing ${shown.length} of ${count} results.`
        : `${count} ${count === 1 ? 'result' : 'results'}.`) : 'No results found.')
        + (failed ? ' Some pages are temporarily unavailable.' : '');
  }

  search();
})();
