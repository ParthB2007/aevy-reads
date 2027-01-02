const $ = id => document.getElementById(id);

const READ_KEY = 'aevy_read_urls';
const VOTER_ID_KEY = 'aevy_voter_id';
const LOCAL_VOTES_KEY = 'aevy_local_votes';
const VOTER_ID_RE = /^[a-zA-Z0-9_-]{16,64}$/;

const API_BASE = (document.querySelector('meta[name="upvotes-api"]')?.getAttribute('content') || '')
  .trim()
  .replace(/\/+$/, '');

let all = [];
let subOnly = false;
let useLocalVotes = !API_BASE;
let voteCounts = new Map();
let votedSet = new Set();
const votesInFlight = new Set();
const uiByUrl = new Map();

function loadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function saveJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage failures (e.g. private mode or quota limits).
  }
}

function loadUrlSet(key) {
  const parsed = loadJson(key, []);
  if (!Array.isArray(parsed)) return new Set();
  return new Set(parsed.filter(u => typeof u === 'string' && u.length > 0));
}

function generateVoterId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

function getOrCreateVoterId() {
  try {
    const existing = localStorage.getItem(VOTER_ID_KEY);
    if (existing && VOTER_ID_RE.test(existing)) return existing;
  } catch {
    // Fall through to ephemeral ID.
  }
  const fresh = generateVoterId();
  try {
    localStorage.setItem(VOTER_ID_KEY, fresh);
  } catch {
    // Ignore storage failures.
  }
  return fresh;
}

const readSet = loadUrlSet(READ_KEY);
const localVotedSet = loadUrlSet(LOCAL_VOTES_KEY);
const voterId = getOrCreateVoterId();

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
const dayMonth = d => {
  if (!d) return '';
  const dt = new Date(d + 'T00:00:00');
  return Number.isNaN(dt.getTime())
    ? d
    : dt.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
};
const monthYear = d => {
  if (!d) return '';
  const dt = new Date(d + 'T00:00:00');
  return Number.isNaN(dt.getTime())
    ? d
    : dt.toLocaleDateString('en-IN', { month: 'short', year: 'numeric' });
};
const isSameMonthYear = (a, b) => {
  if (!a || !b) return false;
  const da = new Date(a + 'T00:00:00');
  const db = new Date(b + 'T00:00:00');
  return !Number.isNaN(da.getTime())
    && !Number.isNaN(db.getTime())
    && da.getFullYear() === db.getFullYear()
    && da.getMonth() === db.getMonth();
};
const safeThumb = p => (typeof p === 'string' && /^thumbs\/[\w.-]+\.webp$/i.test(p) ? p : null);
const makeFallbackMark = h => {
  const mark = document.createElement('i');
  mark.className = 'card-mark';
  mark.setAttribute('aria-hidden', 'true');
  mark.textContent = (h || '?')[0].toUpperCase();
  return mark;
};
const formatCardDates = a => {
  const pub = a.published && a.published !== a.found ? a.published : null;
  if (pub && a.found) {
    const text = isSameMonthYear(pub, a.found)
      ? `Published ${dayMonth(pub)} · Logged ${day(a.found)}`
      : `Published ${monthYear(pub)} · Logged ${monthYear(a.found)}`;
    return {
      text,
      title: `Published ${day(pub)} · Logged ${day(a.found)}`,
    };
  }
  if (a.found) {
    return { text: `Logged ${day(a.found)}`, title: `Logged ${day(a.found)}` };
  }
  if (a.published) {
    return { text: `Published ${day(a.published)}`, title: `Published ${day(a.published)}` };
  }
  return { text: '—', title: '' };
};

function formatDateTime(value, fallbackDate) {
  if (value) {
    const dt = new Date(value.length === 10 ? value + 'T00:00:00' : value);
    if (!Number.isNaN(dt.getTime())) {
      return dt.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
    }
  }
  return fallbackDate ? day(fallbackDate) : '—';
}

function getVoteCount(url) {
  if (useLocalVotes) return localVotedSet.has(url) ? 1 : 0;
  return voteCounts.get(url) ?? 0;
}

function hasVoted(url) {
  return useLocalVotes ? localVotedSet.has(url) : votedSet.has(url);
}

function setVotesStatus(message) {
  const el = $('votes-status');
  if (el) el.textContent = message || '';
}

function compareDatesDesc(a, b) {
  if (a.found && b.found) return b.found.localeCompare(a.found);
  if (a.found) return -1;
  if (b.found) return 1;
  return 0;
}

function compareDatesAsc(a, b) {
  if (a.found && b.found) return a.found.localeCompare(b.found);
  if (a.found) return -1;
  if (b.found) return 1;
  return 0;
}

function filterAndSortArticles(items, opts) {
  const q = (opts.q || '').trim().toLowerCase();
  const domain = opts.domain || '';
  const isSubOnly = Boolean(opts.subOnly);
  const readFilter = opts.readFilter || '';
  const sort = opts.sort || 'newest';
  const readLookup = opts.readSet || new Set();
  const getCount = opts.getVoteCount || (() => 0);

  const indexed = [];
  items.forEach((a, idx) => {
    if (!a || !a.url) return;
    const h = host(a.url);
    if (domain && h !== domain) return;
    if (isSubOnly && !isSub(a.url)) return;
    const isRead = readLookup.has(a.url);
    if (readFilter === 'read' && !isRead) return;
    if (readFilter === 'unread' && isRead) return;
    if (q) {
      const hay = `${a.title || ''} ${a.description || ''} ${a.author || ''} ${a.publication || ''} ${h} ${a.url}`
        .toLowerCase();
      if (!hay.includes(q)) return;
    }
    indexed.push({ a, idx });
  });

  indexed.sort((x, y) => {
    if (sort === 'upvotes') {
      return getCount(y.a.url) - getCount(x.a.url)
        || compareDatesDesc(x.a, y.a)
        || x.idx - y.idx;
    }
    if (sort === 'oldest') {
      return compareDatesAsc(x.a, y.a) || x.idx - y.idx;
    }
    if (sort === 'title') {
      const at = x.a.title || x.a.url;
      const bt = y.a.title || y.a.url;
      return at.localeCompare(bt, undefined, { sensitivity: 'base' }) || x.idx - y.idx;
    }
    return compareDatesDesc(x.a, y.a) || x.idx - y.idx;
  });

  return indexed.map(entry => entry.a);
}

function updateReadKpi() {
  const el = $('kpi-read');
  if (!el) return;
  if (!all.length) {
    el.textContent = '—';
    return;
  }
  const readCount = all.filter(a => a?.url && readSet.has(a.url)).length;
  el.textContent = `${readCount} / ${all.length}`;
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

function updateKpis(items, lastScraped) {
  const subCount = items.filter(a => isSub(a.url)).length;
  const latest = items.map(a => a.found).filter(Boolean).sort().at(-1);

  $('kpi-total').textContent = String(items.length);
  $('kpi-substack').textContent = String(subCount);
  $('kpi-scraped').textContent = formatDateTime(lastScraped, latest);
  $('kpi-latest').textContent = latest ? day(latest) : '—';
  updateReadKpi();
}

function applyUpvoteState(btn, url, labelTitle, compact) {
  const voted = hasVoted(url);
  const count = getVoteCount(url);
  btn.setAttribute('aria-pressed', String(voted));
  btn.setAttribute('aria-label', `Upvote ${labelTitle}`);
  btn.setAttribute('aria-busy', String(votesInFlight.has(url)));
  if (compact) btn.title = voted ? 'Remove upvote' : 'Upvote';
  const countEl = btn.querySelector('.upvote-count');
  if (countEl) countEl.textContent = String(count);
}

function applyTickState(btn, url, labelTitle, compact) {
  const isRead = readSet.has(url);
  btn.setAttribute('aria-pressed', String(isRead));
  btn.setAttribute('aria-label', `Mark ${labelTitle} as ${isRead ? 'unread' : 'read'}`);
  if (compact) {
    btn.title = isRead ? 'Read' : 'Mark read';
  } else {
    const labelEl = btn.querySelector('.tick-label');
    if (labelEl) labelEl.textContent = isRead ? 'Read' : 'Mark read';
  }
}

function makeUpvoteButton(url, labelTitle, compact) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = compact ? 'action-btn upvote-btn is-compact' : 'action-btn upvote-btn';
  const icon = document.createElement('span');
  icon.className = 'action-icon';
  icon.setAttribute('aria-hidden', 'true');
  icon.textContent = '▲';
  const count = document.createElement('span');
  count.className = 'upvote-count';
  btn.append(icon, count);
  applyUpvoteState(btn, url, labelTitle, compact);
  btn.addEventListener('click', () => {
    toggleUpvote(url, compact ? 'row-upvote' : 'card-upvote');
  });
  return btn;
}

function makeTickButton(url, labelTitle, compact) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = compact ? 'action-btn tick-btn is-compact' : 'action-btn tick-btn';
  const icon = document.createElement('span');
  icon.className = 'action-icon';
  icon.setAttribute('aria-hidden', 'true');
  icon.textContent = '✓';
  btn.append(icon);
  if (!compact) {
    const label = document.createElement('span');
    label.className = 'tick-label';
    btn.append(label);
  }
  applyTickState(btn, url, labelTitle, compact);
  btn.addEventListener('click', () => {
    toggleRead(url, compact ? 'row-tick' : 'card-tick');
  });
  return btn;
}

function syncArticleUi(url) {
  const refs = uiByUrl.get(url);
  if (!refs) return;
  const isRead = readSet.has(url);
  for (const item of refs.cards) {
    item.el.dataset.read = String(isRead);
    applyUpvoteState(item.upvoteBtn, url, item.labelTitle, false);
    applyTickState(item.tickBtn, url, item.labelTitle, false);
  }
  for (const item of refs.rows) {
    item.el.dataset.read = String(isRead);
    applyUpvoteState(item.upvoteBtn, url, item.labelTitle, true);
    applyTickState(item.tickBtn, url, item.labelTitle, true);
  }
}

function restoreFocus(url, focusSlot) {
  const refs = uiByUrl.get(url);
  if (!refs || !focusSlot) return;
  const target = focusSlot === 'card-upvote'
    ? refs.cards[0]?.upvoteBtn
    : focusSlot === 'row-upvote'
      ? refs.rows[0]?.upvoteBtn
      : focusSlot === 'card-tick'
        ? refs.cards[0]?.tickBtn
        : focusSlot === 'row-tick'
          ? refs.rows[0]?.tickBtn
          : null;
  if (target) target.focus({ preventScroll: true });
}

function toggleRead(url, focusSlot) {
  if (!url) return;
  if (readSet.has(url)) {
    readSet.delete(url);
  } else {
    readSet.add(url);
  }
  saveJson(READ_KEY, [...readSet]);
  updateReadKpi();

  const readFilter = $('read-filter')?.value || '';
  if (readFilter) {
    render();
    restoreFocus(url, focusSlot);
  } else {
    syncArticleUi(url);
  }
}

async function toggleUpvote(url, focusSlot) {
  if (!url || votesInFlight.has(url)) return;

  const sortMode = $('sort')?.value || 'newest';

  if (useLocalVotes) {
    if (localVotedSet.has(url)) {
      localVotedSet.delete(url);
    } else {
      localVotedSet.add(url);
    }
    saveJson(LOCAL_VOTES_KEY, [...localVotedSet]);
    if (sortMode === 'upvotes') {
      render();
      restoreFocus(url, focusSlot);
    } else {
      syncArticleUi(url);
    }
    return;
  }

  const prevVoted = votedSet.has(url);
  const prevCount = voteCounts.get(url) ?? 0;
  const nextVoted = !prevVoted;
  const nextCount = Math.max(0, prevCount + (nextVoted ? 1 : -1));

  votesInFlight.add(url);
  if (nextVoted) votedSet.add(url);
  else votedSet.delete(url);
  voteCounts.set(url, nextCount);
  syncArticleUi(url);

  try {
    const res = await fetch(`${API_BASE}/api/votes/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ articleId: url, voterId }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (typeof data?.count === 'number' && Number.isFinite(data.count)) {
      voteCounts.set(url, Math.max(0, Math.floor(data.count)));
    }
    if (typeof data?.voted === 'boolean') {
      if (data.voted) votedSet.add(url);
      else votedSet.delete(url);
    }
    setVotesStatus('');
  } catch {
    if (prevVoted) votedSet.add(url);
    else votedSet.delete(url);
    voteCounts.set(url, prevCount);
    setVotesStatus('Could not update upvote — please try again');
  } finally {
    votesInFlight.delete(url);
    if (($('sort')?.value || 'newest') === 'upvotes') {
      render();
      restoreFocus(url, focusSlot);
    } else {
      syncArticleUi(url);
    }
  }
}

async function loadVotes() {
  if (!API_BASE) {
    useLocalVotes = true;
    setVotesStatus('Upvotes local only until API is configured');
    return;
  }
  try {
    const res = await fetch(`${API_BASE}/api/votes?voter=${encodeURIComponent(voterId)}`, {
      cache: 'no-store',
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const counts = new Map();
    if (data && data.counts && typeof data.counts === 'object') {
      for (const [url, count] of Object.entries(data.counts)) {
        if (typeof count === 'number' && Number.isFinite(count) && count >= 0) {
          counts.set(url, Math.floor(count));
        }
      }
    }
    const voted = new Set();
    if (Array.isArray(data?.voted)) {
      for (const url of data.voted) {
        if (typeof url === 'string' && url.length > 0) voted.add(url);
      }
    }
    voteCounts = counts;
    votedSet = voted;
    useLocalVotes = false;
    setVotesStatus('');
  } catch {
    useLocalVotes = true;
    setVotesStatus('Upvote server unreachable — showing local state');
  }
}

function registerUiRef(url, bucket, entry) {
  let refs = uiByUrl.get(url);
  if (!refs) {
    refs = { cards: [], rows: [] };
    uiByUrl.set(url, refs);
  }
  refs[bucket].push(entry);
}

function render() {
  const q = $('q').value.trim().toLowerCase();
  const domain = $('domain').value;
  const readFilter = $('read-filter')?.value || '';
  const sort = $('sort')?.value || 'newest';

  const rows = filterAndSortArticles(all, {
    q,
    domain,
    subOnly,
    readFilter,
    sort,
    readSet,
    getVoteCount,
  });

  const grid = $('grid');
  const table = $('ledger-table');
  const tbody = $('ledger-body');
  grid.textContent = '';
  tbody.textContent = '';
  uiByUrl.clear();

  rows.forEach((a, idx) => {
    const h = host(a.url) || 'link';
    const pubLabel = a.publication || h;
    const showAuthor = a.author && a.author.toLowerCase() !== pubLabel.toLowerCase();
    const num = String(idx + 1).padStart(2, '0');
    const dates = formatCardDates(a);
    const thumb = safeThumb(a.image);
    const labelTitle = a.title || a.url;
    const isRead = readSet.has(a.url);

    const card = document.createElement('article');
    card.className = 'card';
    card.dataset.read = String(isRead);

    const top = document.createElement('div');
    top.className = 'card-top';
    const indexEl = document.createElement('span');
    indexEl.className = 'card-index';
    indexEl.textContent = `NO. ${num}`;
    const siteEl = document.createElement('span');
    siteEl.textContent = pubLabel;
    siteEl.title = h;
    top.append(indexEl, siteEl);

    const mediaLink = document.createElement('a');
    mediaLink.className = 'card-media-link';
    mediaLink.href = a.url;
    mediaLink.target = '_blank';
    mediaLink.rel = 'noopener noreferrer';
    const media = document.createElement('div');
    media.className = 'card-media';
    if (thumb) {
      const img = document.createElement('img');
      img.src = thumb;
      img.alt = '';
      img.loading = 'lazy';
      img.decoding = 'async';
      img.onerror = () => {
        media.textContent = '';
        media.classList.add('is-fallback');
        media.append(makeFallbackMark(h));
      };
      media.append(img);
    } else {
      media.classList.add('is-fallback');
      media.append(makeFallbackMark(h));
    }
    mediaLink.append(media);

    const body = document.createElement('div');
    body.className = 'card-body';
    const title = document.createElement('h2');
    const titleLink = document.createElement('a');
    titleLink.className = 'card-title-link';
    titleLink.href = a.url;
    titleLink.target = '_blank';
    titleLink.rel = 'noopener noreferrer';
    titleLink.textContent = labelTitle;
    title.append(titleLink);
    body.append(title);

    if (a.description) {
      const desc = document.createElement('p');
      desc.className = 'card-desc';
      desc.textContent = a.description;
      body.append(desc);
    }

    if (showAuthor || Number.isFinite(a.read_time)) {
      const meta = document.createElement('div');
      meta.className = 'card-meta';
      if (showAuthor) {
        const authorEl = document.createElement('span');
        authorEl.textContent = a.author;
        meta.append(authorEl);
      }
      if (showAuthor && Number.isFinite(a.read_time)) {
        const sep = document.createElement('span');
        sep.setAttribute('aria-hidden', 'true');
        sep.textContent = '·';
        meta.append(sep);
      }
      if (Number.isFinite(a.read_time)) {
        const readEl = document.createElement('span');
        readEl.className = 'card-read';
        readEl.textContent = `${a.read_time} min read`;
        meta.append(readEl);
      }
      body.append(meta);
    }

    const actions = document.createElement('div');
    actions.className = 'card-actions';
    const cardUpvote = makeUpvoteButton(a.url, labelTitle, false);
    const cardTick = makeTickButton(a.url, labelTitle, false);
    actions.append(cardUpvote, cardTick);

    const foot = document.createElement('div');
    foot.className = 'card-foot';
    const dateEl = document.createElement('span');
    dateEl.textContent = dates.text;
    if (dates.title) dateEl.title = dates.title;
    const cta = document.createElement('a');
    cta.className = 'card-cta';
    cta.href = a.url;
    cta.target = '_blank';
    cta.rel = 'noopener noreferrer';
    cta.textContent = 'Read →';
    foot.append(dateEl, cta);

    card.append(top, mediaLink, body, actions, foot);
    grid.append(card);
    registerUiRef(a.url, 'cards', {
      el: card,
      upvoteBtn: cardUpvote,
      tickBtn: cardTick,
      labelTitle,
    });

    const tr = document.createElement('tr');
    tr.dataset.read = String(isRead);

    const tdNum = document.createElement('td');
    tdNum.textContent = num;

    const tdTitle = document.createElement('td');
    const link = document.createElement('a');
    link.href = a.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = labelTitle;
    tdTitle.append(link);
    if (showAuthor) {
      const authorSub = document.createElement('span');
      authorSub.className = 'ledger-author';
      authorSub.textContent = a.author;
      tdTitle.append(authorSub);
    }

    const tdHost = document.createElement('td');
    tdHost.textContent = pubLabel;
    if (pubLabel !== h) tdHost.title = h;

    const tdRead = document.createElement('td');
    tdRead.textContent = Number.isFinite(a.read_time) ? `${a.read_time} min` : '—';

    const tdDate = document.createElement('td');
    const pubDiff = a.found && a.published && a.published !== a.found ? a.published : null;
    tdDate.textContent = a.found ? day(a.found) : (a.published ? day(a.published) : '—');
    if (pubDiff) {
      const pubSub = document.createElement('span');
      pubSub.className = 'ledger-pub-date';
      pubSub.textContent = `Pub ${isSameMonthYear(pubDiff, a.found) ? day(pubDiff) : monthYear(pubDiff)}`;
      pubSub.title = `Published ${day(pubDiff)}`;
      tdDate.append(pubSub);
    }

    const tdActions = document.createElement('td');
    tdActions.className = 'ledger-actions';
    const rowUpvote = makeUpvoteButton(a.url, labelTitle, true);
    const rowTick = makeTickButton(a.url, labelTitle, true);
    tdActions.append(rowUpvote, rowTick);

    tr.append(tdNum, tdTitle, tdHost, tdRead, tdDate, tdActions);
    tbody.append(tr);
    registerUiRef(a.url, 'rows', {
      el: tr,
      upvoteBtn: rowUpvote,
      tickBtn: rowTick,
      labelTitle,
    });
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
  if (q || domain || subOnly || readFilter || sort !== 'newest') {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = 'Reset filters';
    btn.onclick = () => {
      $('q').value = '';
      $('domain').value = '';
      if ($('read-filter')) $('read-filter').value = '';
      if ($('sort')) $('sort').value = 'newest';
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

if ($('read-filter')) $('read-filter').addEventListener('change', render);
if ($('sort')) $('sort').addEventListener('change', render);

Promise.all([
  fetch('articles.json', { cache: 'no-store' }).then(r => {
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  }),
  fetch('status.json', { cache: 'no-store' })
    .then(r => (r.ok ? r.json() : null))
    .catch(() => null),
])
  .then(async ([data, status]) => {
    all = Array.isArray(data) ? data : [];
    updateKpis(all, status?.last_scraped || null);
    populateDomains(all);
    if (!API_BASE) {
      useLocalVotes = true;
      setVotesStatus('Upvotes local only until API is configured');
      render();
      return;
    }
    render();
    await loadVotes();
    render();
  })
  .catch(() => {
    $('count').textContent = 'Could not load articles.json. Serve over HTTP and check the file path.';
  });
