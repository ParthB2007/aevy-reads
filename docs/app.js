const $ = id => document.getElementById(id);
let all = [];
let subOnly = false;

const parseUrl = u => {
  try { return new URL(u); } catch { return null; }
};
const host = u => {
  const p = parseUrl(u);
  return p ? p.hostname.replace(/^www\./, '') : '';
};
const isSub = u => {
  const p = parseUrl(u);
  if (!p) return false;
  const h = p.hostname.replace(/^www\./, '');
  return h.endsWith('substack.com') || p.pathname.includes('/p/');
};
const day = d => {
  if (!d) return '—';
  const dt = new Date(d + 'T00:00:00');
  return Number.isNaN(dt.getTime())
    ? d
    : dt.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
};

function formatDateTime(headerValue, fallbackDate) {
  if (headerValue) {
    const dt = new Date(headerValue);
    if (!Number.isNaN(dt.getTime())) {
      return dt.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
    }
  }
  return fallbackDate ? day(fallbackDate) : '—';
}

function populateDomains(items) {
  const sel = $('domain');
  const current = sel.value;
  const counts = new Map();
  for (const a of items) {
    const h = host(a.url);
    if (h) counts.set(h, (counts.get(h) || 0) + 1);
  }
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  sel.textContent = '';
  const allOpt = document.createElement('option');
  allOpt.value = '';
  allOpt.textContent = 'All domains';
  sel.append(allOpt);
  for (const [h, n] of sorted) {
    const opt = document.createElement('option');
    opt.value = h;
    opt.textContent = `${h} (${n})`;
    sel.append(opt);
  }
  if (counts.has(current)) sel.value = current;
}

function updateKpis(items, lastModifiedHeader) {
  const subCount = items.filter(a => isSub(a.url)).length;
  const latest = items.map(a => a.found).filter(Boolean).sort().at(-1);

  $('kpi-total').textContent = String(items.length);
  $('kpi-substack').textContent = String(subCount);
  $('kpi-scraped').textContent = formatDateTime(lastModifiedHeader, latest);
  $('kpi-latest').textContent = latest ? day(latest) : '—';
}

function render() {
  const q = $('q').value.trim().toLowerCase();
  const domain = $('domain').value;

  const rows = all.filter(a => {
    if (!a || !a.url) return false;
    const h = host(a.url);
    if (domain && h !== domain) return false;
    if (subOnly && !isSub(a.url)) return false;
    if (!q) return true;
    return `${a.title || ''} ${h} ${a.url}`.toLowerCase().includes(q);
  });

  const grid = $('grid');
  const table = $('ledger-table');
  const tbody = $('ledger-body');
  grid.textContent = '';
  tbody.textContent = '';

  rows.forEach((a, idx) => {
    const h = host(a.url) || 'link';
    const num = String(idx + 1).padStart(2, '0');

    const card = document.createElement('a');
    card.className = 'card';
    card.href = a.url;
    card.target = '_blank';
    card.rel = 'noopener noreferrer';

    const top = document.createElement('div');
    top.className = 'card-top';
    const indexEl = document.createElement('span');
    indexEl.className = 'card-index';
    indexEl.textContent = `NO. ${num}`;
    const siteEl = document.createElement('span');
    siteEl.textContent = h;
    top.append(indexEl, siteEl);

    const body = document.createElement('div');
    body.className = 'card-body';
    const mark = document.createElement('i');
    mark.className = 'card-mark';
    mark.setAttribute('aria-hidden', 'true');
    mark.textContent = h[0].toUpperCase();
    const title = document.createElement('h2');
    title.textContent = a.title || a.url;
    body.append(mark, title);

    const foot = document.createElement('div');
    foot.className = 'card-foot';
    const dateEl = document.createElement('span');
    dateEl.textContent = day(a.found);
    const cta = document.createElement('span');
    cta.className = 'card-cta';
    cta.textContent = 'Read →';
    foot.append(dateEl, cta);

    card.append(top, body, foot);
    grid.append(card);

    const tr = document.createElement('tr');
    const tdNum = document.createElement('td');
    tdNum.textContent = num;
    const tdTitle = document.createElement('td');
    const link = document.createElement('a');
    link.href = a.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = a.title || a.url;
    tdTitle.append(link);
    const tdHost = document.createElement('td');
    tdHost.textContent = h;
    const tdDate = document.createElement('td');
    tdDate.textContent = day(a.found);
    tr.append(tdNum, tdTitle, tdHost, tdDate);
    tbody.append(tr);
  });

  const empty = rows.length === 0;
  grid.hidden = empty;
  table.hidden = empty;
  $('act-meta').textContent = `${rows.length} of ${all.length} shown`;
  $('count').textContent = rows.length
    ? `${rows.length} ${rows.length === 1 ? 'article' : 'articles'} in view`
    : all.length
      ? 'No matching articles for the current filters.'
      : 'No articles yet. Run scrape.py to populate articles.json.';

  const resetWrap = $('reset-wrap');
  resetWrap.textContent = '';
  if (q || domain || subOnly) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = 'Reset filters';
    btn.onclick = () => {
      $('q').value = '';
      $('domain').value = '';
      subOnly = false;
      $('sub').setAttribute('aria-pressed', 'false');
      render();
    };
    resetWrap.append(btn);
  }
}

$('q').addEventListener('input', render);

$('domain').addEventListener('change', () => {
  if ($('domain').value && subOnly) {
    subOnly = false;
    $('sub').setAttribute('aria-pressed', 'false');
  }
  render();
});

$('sub').addEventListener('click', () => {
  subOnly = !subOnly;
  if (subOnly) {
    $('domain').value = '';
  }
  $('sub').setAttribute('aria-pressed', String(subOnly));
  render();
});

// If index.html is at repo root while scrape.py writes docs/articles.json, change to 'docs/articles.json'.
fetch('articles.json', { cache: 'no-store' })
  .then(async r => {
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const lastModified = r.headers.get('Last-Modified');
    const data = await r.json();
    return { data, lastModified };
  })
  .then(({ data, lastModified }) => {
    all = Array.isArray(data) ? data : [];
    updateKpis(all, lastModified);
    populateDomains(all);
    render();
  })
  .catch(() => {
    $('count').textContent = 'Could not load articles.json. Serve over HTTP and check the file path.';
  });
