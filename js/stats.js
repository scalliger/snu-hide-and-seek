// Owner-only stats page. Signs in with Google; the database rules only let
// the owner's account read the stats, so nobody else can see these numbers
// even if they find this page.
import { FIREBASE_CONFIG, FIREBASE_SDK } from './config.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const body = $('#st-body');
const actions = $('#st-actions');
const NS = 'http://www.w3.org/2000/svg';

// ─── Theme (same rule as the game: dark unless day was picked) ───
function themeNow() {
  return localStorage.getItem('snuhs-theme') === 'day' ? 'day' : 'night';
}
document.documentElement.dataset.theme = themeNow();

// ─── Small helpers ───
const fmt = (n) => (n >= 10000 ? (n / 1000).toFixed(n >= 100000 ? 0 : 1).replace(/\.0$/, '') + 'K' : Math.round(n).toLocaleString('en-IN'));
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
const dayKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const lastDays = (n) => {
  const out = [];
  const now = new Date();
  for (let i = n - 1; i >= 0; i--) out.push(dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - i)));
  return out;
};
const shortDate = (key) => {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
};
const el = (tag, attrs = {}, parent) => {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (parent) parent.appendChild(n);
  return n;
};
// Clean axis: steps of 1, 2 or 5 (×10ⁿ), at most 5 gridlines.
function niceScale(v) {
  const top = Math.max(1, v);
  for (let p = 1; ; p *= 10) {
    for (const m of [1, 2, 5]) {
      const step = m * p;
      const n = Math.ceil(top / step);
      if (n <= 5) return { max: n * step, step, n };
    }
  }
}
function msg(html, buttons = '') {
  body.innerHTML = `<div class="st-msg">${html}${buttons}</div>`;
}

// ─── Firebase ───
let m;
let auth;
let db;
async function boot() {
  if (!FIREBASE_CONFIG) return msg('<p>Online play isn’t set up, so there are no stats to show.</p>');
  const base = `https://www.gstatic.com/firebasejs/${FIREBASE_SDK}`;
  const [appM, authM, dbM] = await Promise.all([import(`${base}/firebase-app.js`), import(`${base}/firebase-auth.js`), import(`${base}/firebase-database.js`)]);
  m = { ...authM, ...dbM };
  // Separate app name, so signing in here never touches your game session.
  const app = appM.initializeApp(FIREBASE_CONFIG, 'owner-stats');
  auth = authM.getAuth(app);
  db = dbM.getDatabase(app);
  authM.onAuthStateChanged(auth, async (user) => {
    if (!user) return signedOut();
    // The database rules decide who the owner is, so this page never names them.
    try { await m.get(m.ref(db, 'stats/daily/0000-00-00')); } catch { return notOwner(user); }
    $('#st-sub').textContent = `Only you can see this page. Signed in as ${user.email}.`;
    actions.innerHTML = '<button class="btn" id="refresh">Refresh</button><button class="btn text" id="signout">Sign out</button>';
    $('#refresh').onclick = load;
    $('#signout').onclick = () => m.signOut(auth);
    load();
    clearInterval(window.__statsTimer);
    window.__statsTimer = setInterval(load, 60000);
  });
}

function signedOut() {
  actions.innerHTML = '';
  msg('<p>Sign in with your Google account to see who’s playing.</p>', '<button class="btn primary big" id="signin" style="max-width:320px">Sign in with Google</button>');
  $('#signin').onclick = async () => {
    try {
      const provider = new m.GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      await m.signInWithPopup(auth, provider);
    } catch (e) {
      msg(`<p>Sign-in didn’t finish: ${String(e.code || e.message).replace('auth/', '')}. Try again.</p>`, '<button class="btn" onclick="location.reload()">Try again</button>');
    }
  };
}

function notOwner(user) {
  actions.innerHTML = '';
  $('#st-sub').textContent = '';
  msg(`<p>This page is only for the site owner. You’re signed in as ${user.email}.</p>`, '<button class="btn" id="signout2">Sign out</button>');
  $('#signout2').onclick = () => m.signOut(auth);
}

async function load() {
  try {
    const [statsSnap, gamesSnap, whoSnap, pubSnap] = await Promise.all([
      m.get(m.ref(db, 'stats')), m.get(m.ref(db, 'games')),
      m.get(m.ref(db, 'reviews/who')).catch(() => null), m.get(m.ref(db, 'reviews/public')).catch(() => null),
    ]);
    render(statsSnap.val() || {}, gamesSnap.val() || {}, { who: whoSnap?.val() || {}, pub: pubSnap?.val() || {} });
  } catch (e) {
    msg(`<p>Couldn’t load the stats (${e.message}). The database rules may not be published yet.</p>`);
  }
}

// ─── Numbers ───
function compute(stats, games) {
  const daily = stats.daily || {};
  const users = stats.users || {};
  const played = stats.games || {};
  const days = lastDays(30);
  const keys = (d, k) => Object.keys(daily[d]?.[k] || {});
  const union = (ds, k) => { const s = new Set(); ds.forEach((d) => keys(d, k).forEach((u) => s.add(u))); return s; };
  const now = Date.now();

  let liveGames = 0;
  let lobbies = 0;
  let online = 0;
  for (const g of Object.values(games)) {
    const meta = g.meta || {};
    const fresh = now - (meta.createdAt || 0) < 12 * 3600e3;
    const live = meta.startAt && !meta.endedAt && now < (meta.endsAt || 0) + 300e3;
    if (live) liveGames++;
    else if (!meta.startAt && fresh) lobbies++;
    if (live || (!meta.startAt && fresh)) online += Object.values(g.players || {}).filter((p) => p.online && !p.bot).length;
  }
  const allPlayers = union(Object.keys(daily), 'players');
  const thisWeek = union(days.slice(23), 'players');
  const lastWeek = union(days.slice(16, 23), 'players');
  const gameList = Object.entries(played).map(([code, g]) => ({ code, ...g })).sort((a, b) => b.at - a.at);
  const sizes = gameList.map((g) => g.players || 0).filter(Boolean);
  const userList = Object.values(users);
  const weekStart = days[23];
  const newUsers = userList.filter((u) => u.first >= weekStart);
  const fromInvite = newUsers.filter((u) => u.via === 'invite').length;
  const cameBack = userList.filter((u) => (u.days || 1) >= 2).length;
  const shares = days.slice(23).reduce((s, d) => s + keys(d, 'shares').length, 0);
  const dev = { android: 0, iphone: 0, computer: 0 };
  userList.forEach((u) => { if (dev[u.dev] !== undefined) dev[u.dev]++; });
  // Most players in games at the same time, worked out from game start and end times.
  const events = [];
  for (const g of gameList) {
    const end = g.ended || g.at + (g.mins || 30) * 60000;
    events.push([g.at, g.players || 0], [end, -(g.players || 0)]);
  }
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let cur = 0;
  let peak = 0;
  for (const [, dlt] of events) { cur += dlt; peak = Math.max(peak, cur); }

  return {
    days,
    visitors: days.map((d) => keys(d, 'visitors').length),
    players: days.map((d) => keys(d, 'players').length),
    gamesPerDay: days.map((d) => keys(d, 'games').length),
    today: { visitors: keys(days[29], 'visitors').length, players: keys(days[29], 'players').length },
    liveGames, lobbies, online, peak,
    totalPlayers: allPlayers.size,
    totalVisitors: userList.length,
    totalGames: gameList.length,
    avgSize: sizes.length ? sizes.reduce((a, b) => a + b, 0) / sizes.length : 0,
    practice30: union(days, 'practice').size,
    thisWeek: thisWeek.size,
    lastWeek: lastWeek.size,
    newUsers: newUsers.length,
    fromInvite,
    cameBack,
    shares,
    dev,
    recent: gameList.slice(0, 12),
  };
}

// ─── Render ───
function tile(label, value, delta, cls = '') {
  return `<div class="tile ${cls}"><p class="tile-l">${label}</p><p class="tile-v">${value}</p>${delta ? `<p class="tile-d ${delta.cls || ''}">${delta.text}</p>` : ''}</div>`;
}

function render(stats, games, reviews = { who: {}, pub: {} }) {
  const c = compute(stats, games);
  const rv = reviewData(reviews);
  const growth = c.lastWeek ? Math.round(((c.thisWeek - c.lastWeek) / c.lastWeek) * 100) : null;
  const growthDelta = growth === null
    ? { text: c.thisWeek ? 'New this week' : 'No players yet' }
    : { text: `${growth >= 0 ? '▲' : '▼'} ${Math.abs(growth)}% vs last week`, cls: growth >= 0 ? 'up' : 'down' };
  const devTotal = c.dev.android + c.dev.iphone + c.dev.computer;

  body.innerHTML = `
    <section class="st-section">
      <h2>Right now</h2>
      <div class="tiles">
        ${tile('Players online', fmt(c.online), { text: 'In lobbies and live games' }, 'live')}
        ${tile('Live games', fmt(c.liveGames), { text: `${c.lobbies} more in the lobby` })}
        ${tile('Players today', fmt(c.today.players), { text: `${fmt(c.today.visitors)} opened the site` })}
        ${tile('Most at once', fmt(c.peak), { text: 'Players in games at the same time' })}
      </div>
    </section>
    <section class="st-section">
      <h2>Is it spreading?</h2>
      <p class="st-note">The signs that a game is going viral: more players each week, new people arriving through invite links, and people coming back.</p>
      <div class="tiles">
        ${tile('Players this week', fmt(c.thisWeek), growthDelta)}
        ${tile('Came from an invite', c.newUsers ? `${pct(c.fromInvite, c.newUsers)}%` : '–', { text: `${c.fromInvite} of ${c.newUsers} new people this week` })}
        ${tile('Came back another day', c.totalVisitors ? `${pct(c.cameBack, c.totalVisitors)}%` : '–', { text: `${c.cameBack} of ${c.totalVisitors} people` })}
        ${tile('Invites shared', fmt(c.shares), { text: 'Taps on Invite, last 7 days' })}
      </div>
    </section>
    <section class="st-section" id="reviews">
      <h2>Reviews</h2>
      <p class="st-note">The review wall shows stars and words only. The names below are only on this page.</p>
      <div class="tiles">
        ${tile('Average rating', rv.n ? rv.avg.toFixed(1) + ' ★' : '–', { text: rv.n ? `From ${rv.n} ${rv.n === 1 ? 'review' : 'reviews'}` : 'No reviews yet' })}
        ${tile('Reviews this week', fmt(rv.week), { text: `${rv.hidden} hidden from the wall` })}
        ${tile('Brutal ones', fmt(rv.dist[0] + rv.dist[1]), { text: '1 or 2 stars' })}
        ${tile('Loved it', fmt(rv.dist[3] + rv.dist[4]), { text: '4 or 5 stars' })}
      </div>
      ${rv.list.length ? `<ul class="rv-own">${rv.list.map((r) => `<li class="${r.shown ? '' : 'rv-off'}">
          <div class="rv-own-h"><span><b>${esc(r.n)}</b> <span class="muted">${r.r === 'practice' ? 'played a practice game' : r.r === 'seeker' ? 'played as a seeker' : 'played as a hider'}</span></span><time>${new Date(r.t).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</time></div>
          <p class="rv-own-s"><span class="rv-st" role="img" aria-label="${r.s} out of 5 stars">${'★'.repeat(r.s)}<span class="dim">${'★'.repeat(5 - r.s)}</span></span></p>
          <p class="rv-own-x">${r.x ? esc(r.x) : '<span class="muted">No words, just stars.</span>'}</p>
          <div class="rv-own-f"><span class="muted">${r.g === 'practice' ? 'Practice game' : 'Game ' + esc(r.g)}${r.shown ? '' : ', hidden from the wall'}</span><button class="linkbtn" data-wall="${r.id}" data-on="${r.shown ? 1 : 0}">${r.shown ? 'Hide from wall' : 'Show on wall'}</button></div>
        </li>`).join('')}</ul>` : '<p class="empty-note">Reviews appear here after players rate a game on the results screen.</p>'}
    </section>
    <section class="st-section">
      <h2>All time</h2>
      <div class="tiles">
        ${tile('Players', fmt(c.totalPlayers), { text: 'Different people who joined a game' })}
        ${tile('People who opened it', fmt(c.totalVisitors))}
        ${tile('Games played', fmt(c.totalGames))}
        ${tile('Players per game', c.avgSize ? c.avgSize.toFixed(1) : '–', { text: `${fmt(c.practice30)} tried practice in 30 days` })}
      </div>
    </section>
    <section class="st-section">
      <div class="card">
        <div class="card-h"><h3>People per day, last 30 days</h3><button class="linkbtn" data-table="t-daily">Show as table</button></div>
        <div class="legend"><span><i class="key-line" style="background:var(--viz-1)"></i>Opened the site</span><span><i class="key-line" style="background:var(--viz-2)"></i>Joined a game</span></div>
        <div class="chart" id="ch-daily" tabindex="0" aria-label="Line chart of people who opened the site and people who joined a game each day for the last 30 days. Use the arrow keys to read each day."></div>
        <div class="table-wrap" id="t-daily" hidden></div>
      </div>
      <div class="card">
        <div class="card-h"><h3>Games started per day, last 30 days</h3><button class="linkbtn" data-table="t-games">Show as table</button></div>
        <div class="chart" id="ch-games" tabindex="0" aria-label="Column chart of games started each day for the last 30 days. Use the arrow keys to read each day."></div>
        <div class="table-wrap" id="t-games" hidden></div>
      </div>
      <div class="card">
        <div class="card-h"><h3>Phones people use</h3></div>
        ${devTotal ? `<div class="segbar" role="img" aria-label="Android ${c.dev.android}, iPhone ${c.dev.iphone}, computer ${c.dev.computer}">
          ${[['android', 'Android', 'var(--viz-1)'], ['iphone', 'iPhone', 'var(--viz-2)'], ['computer', 'Computer', 'var(--viz-3)']].map(([k, , col]) => c.dev[k] ? `<div style="flex:${c.dev[k]};background:${col}">${pct(c.dev[k], devTotal) >= 18 ? pct(c.dev[k], devTotal) + '%' : ''}</div>` : '').join('')}
        </div>
        <div class="legend">${[['android', 'Android', 'var(--viz-1)'], ['iphone', 'iPhone', 'var(--viz-2)'], ['computer', 'Computer', 'var(--viz-3)']].map(([k, n, col]) => `<span><i class="key-box" style="background:${col}"></i>${n}: ${c.dev[k]} (${pct(c.dev[k], devTotal)}%)</span>`).join('')}</div>` : '<p class="empty-note">Shows up once people open the site.</p>'}
      </div>
    </section>
    <section class="st-section">
      <h2>Recent games</h2>
      ${c.recent.length ? `<div class="table-wrap"><table class="st-table"><thead><tr><th>Code</th><th>Started</th><th class="num">Players</th><th>Mode</th><th>Area</th><th>Winner</th><th class="num">Length</th></tr></thead><tbody>
        ${c.recent.map((g) => `<tr><td>${g.code}</td><td>${new Date(g.at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</td><td class="num">${g.players || 0}</td><td>${g.mode === 'infection' ? 'Infection' : 'Classic'}</td><td>${{ campus: 'Whole campus', circle: 'Circle', shape: 'Drawn' }[g.area] || 'Whole campus'}</td><td>${g.winner ? (g.winner === 'hiders' ? 'Hiders' : 'Seekers') : 'Still playing'}</td><td class="num">${g.len !== undefined ? g.len + ' min' : '–'}</td></tr>`).join('')}
      </tbody></table></div>` : '<p class="empty-note">No games yet. Share the link to get the first players in.</p>'}
    </section>
    <section class="st-section">
      <h2>More numbers in Firebase</h2>
      <ul class="where">
        <li><a href="https://console.firebase.google.com/project/snu-hide-and-seek/authentication/users" target="_blank" rel="noopener">Authentication, Users</a>: every player who has ever joined, with first and last seen dates.</li>
        <li><a href="https://console.firebase.google.com/project/snu-hide-and-seek/database/snu-hide-and-seek-default-rtdb/usage" target="_blank" rel="noopener">Realtime Database, Usage</a>: phones connected right now and the most at once (the free plan allows 100).</li>
        <li><a href="https://console.firebase.google.com/project/snu-hide-and-seek/hosting/sites" target="_blank" rel="noopener">Hosting</a>: how much the website itself is being downloaded.</li>
      </ul>
    </section>`;

  lineChart($('#ch-daily'), c.days, [{ name: 'Opened the site', color: 'var(--viz-1)', values: c.visitors }, { name: 'Joined a game', color: 'var(--viz-2)', values: c.players }]);
  columnChart($('#ch-games'), c.days, { name: 'Games', color: 'var(--viz-1)', values: c.gamesPerDay });
  $('#t-daily').innerHTML = dayTable(c.days, [['Opened the site', c.visitors], ['Joined a game', c.players]]);
  $('#t-games').innerHTML = dayTable(c.days, [['Games', c.gamesPerDay]]);
  body.querySelectorAll('[data-wall]').forEach((b) => {
    b.onclick = async () => {
      const r = rv.list.find((x) => x.id === b.dataset.wall);
      if (!r) return;
      b.disabled = true;
      try {
        if (b.dataset.on === '1') await m.remove(m.ref(db, `reviews/public/${r.id}`));
        else {
          const pub = { s: r.s, t: Math.floor(r.t / 3600000) * 3600000 };
          if (r.x) pub.x = r.x;
          await m.set(m.ref(db, `reviews/public/${r.id}`), pub);
        }
        load();
      } catch (e) {
        b.disabled = false;
        alert('Couldn’t change that review: ' + e.message);
      }
    };
  });
  body.querySelectorAll('[data-table]').forEach((b) => {
    b.onclick = () => {
      const t = document.getElementById(b.dataset.table);
      t.hidden = !t.hidden;
      b.textContent = t.hidden ? 'Show as table' : 'Hide table';
    };
  });
}

function reviewData({ who, pub }) {
  const list = Object.entries(who || {}).map(([id, r]) => ({ id, ...r, shown: !!pub?.[id] })).sort((a, b) => b.t - a.t);
  const dist = [0, 0, 0, 0, 0];
  let sum = 0;
  for (const r of list) if (r.s >= 1 && r.s <= 5) { dist[r.s - 1]++; sum += r.s; }
  const weekAgo = Date.now() - 7 * 86400e3;
  return { list, dist, n: list.length, avg: list.length ? sum / list.length : 0, week: list.filter((r) => r.t >= weekAgo).length, hidden: list.filter((r) => !r.shown).length };
}

function dayTable(days, cols) {
  return `<table class="st-table"><thead><tr><th>Day</th>${cols.map(([n]) => `<th class="num">${n}</th>`).join('')}</tr></thead><tbody>
    ${days.map((d, i) => `<tr><td>${shortDate(d)}</td>${cols.map(([, v]) => `<td class="num">${v[i]}</td>`).join('')}</tr>`).slice().reverse().join('')}</tbody></table>`;
}

// ─── Charts ───
function frame(box, height) {
  box.innerHTML = '';
  const W = Math.max(300, box.clientWidth || 600);
  const svg = el('svg', { viewBox: `0 0 ${W} ${height}`, role: 'presentation' }, box);
  const tip = document.createElement('div');
  tip.className = 'tip';
  tip.hidden = true;
  box.appendChild(tip);
  return { W, svg, tip };
}

function axes(svg, W, H, M, scale, days) {
  const iw = W - M.l - M.r;
  const ih = H - M.t - M.b;
  const max = scale.max;
  for (let i = 0; i <= scale.n; i++) {
    const v = scale.step * i;
    const y = M.t + ih - (v / max) * ih;
    el('line', { x1: M.l, x2: M.l + iw, y1: y, y2: y, stroke: i === 0 ? 'var(--viz-axis)' : 'var(--viz-grid)', 'stroke-width': 1 }, svg);
    el('text', { x: M.l - 8, y: y + 4, 'text-anchor': 'end', class: 'ax' }, svg).textContent = fmt(v);
  }
  days.forEach((d, i) => {
    if (i % 7 !== 1 && i !== days.length - 1) return;
    const x = M.l + (iw / days.length) * (i + 0.5);
    el('text', { x, y: H - 6, 'text-anchor': 'middle', class: 'ax' }, svg).textContent = i === days.length - 1 ? 'Today' : shortDate(d);
  });
  return { iw, ih };
}

function showTip(tip, x, y, head, rows) {
  tip.replaceChildren();
  const h = document.createElement('div');
  h.className = 'tip-h';
  h.textContent = head;
  tip.appendChild(h);
  for (const r of rows) {
    const row = document.createElement('div');
    row.className = 'tip-r';
    const key = document.createElement('i');
    key.className = r.box ? 'key-box' : 'key-line';
    key.style.background = r.color;
    const b = document.createElement('b');
    b.textContent = r.value;
    const n = document.createElement('span');
    n.textContent = r.name;
    row.append(key, b, n);
    tip.appendChild(row);
  }
  tip.style.left = `${x}px`;
  tip.style.top = `${y}px`;
  tip.hidden = false;
}

function bindHover(box, svg, W, M, n, onIndex) {
  let idx = -1;
  const pick = (clientX) => {
    const r = svg.getBoundingClientRect();
    const x = ((clientX - r.left) / r.width) * W;
    return Math.max(0, Math.min(n - 1, Math.floor(((x - M.l) / (W - M.l - M.r)) * n)));
  };
  svg.addEventListener('pointermove', (e) => { idx = pick(e.clientX); onIndex(idx); });
  svg.addEventListener('pointerleave', () => { idx = -1; onIndex(-1); });
  box.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    idx = idx < 0 ? n - 1 : Math.max(0, Math.min(n - 1, idx + (e.key === 'ArrowRight' ? 1 : -1)));
    onIndex(idx);
  });
  box.addEventListener('blur', () => onIndex(-1));
}

function lineChart(box, days, series) {
  const H = 240;
  const M = { l: 40, r: 64, t: 14, b: 26 };
  const { W, svg, tip } = frame(box, H);
  const scale = niceScale(Math.max(...series.flatMap((s) => s.values)));
  const max = scale.max;
  const { iw, ih } = axes(svg, W, H, M, scale, days);
  const X = (i) => M.l + (iw / days.length) * (i + 0.5);
  const Y = (v) => M.t + ih - (v / max) * ih;
  const cross = el('line', { y1: M.t, y2: M.t + ih, stroke: 'var(--viz-axis)', 'stroke-width': 1, visibility: 'hidden' }, svg);
  const dots = [];
  series.forEach((s) => {
    el('path', { d: s.values.map((v, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)} ${Y(v).toFixed(1)}`).join(''), fill: 'none', stroke: s.color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, svg);
    const last = s.values.length - 1;
    el('circle', { cx: X(last), cy: Y(s.values[last]), r: 4, fill: s.color, stroke: 'var(--viz-surface)', 'stroke-width': 2 }, svg);
    dots.push(el('circle', { r: 4, fill: s.color, stroke: 'var(--viz-surface)', 'stroke-width': 2, visibility: 'hidden' }, svg));
  });
  // End labels, nudged apart only if they would overlap.
  const ends = series.map((s) => ({ s, y: Y(s.values[s.values.length - 1]) })).sort((a, b) => a.y - b.y);
  for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 14) ends[i].y = ends[i - 1].y + 14;
  ends.forEach(({ s, y }) => { el('text', { x: X(days.length - 1) + 10, y: y + 4, class: 'end-l' }, svg).textContent = fmt(s.values[s.values.length - 1]); });
  bindHover(box, svg, W, M, days.length, (i) => {
    if (i < 0) { cross.setAttribute('visibility', 'hidden'); dots.forEach((d) => d.setAttribute('visibility', 'hidden')); tip.hidden = true; return; }
    cross.setAttribute('x1', X(i)); cross.setAttribute('x2', X(i)); cross.setAttribute('visibility', 'visible');
    series.forEach((s, k) => { dots[k].setAttribute('cx', X(i)); dots[k].setAttribute('cy', Y(s.values[i])); dots[k].setAttribute('visibility', 'visible'); });
    const r = svg.getBoundingClientRect();
    showTip(tip, (X(i) / W) * r.width, (Math.min(...series.map((s) => Y(s.values[i]))) / H) * r.height - 10, i === days.length - 1 ? 'Today' : shortDate(days[i]), series.map((s) => ({ name: s.name, color: s.color, value: fmt(s.values[i]) })));
  });
}

function columnChart(box, days, s) {
  const H = 200;
  const M = { l: 40, r: 16, t: 14, b: 26 };
  const { W, svg, tip } = frame(box, H);
  const scale = niceScale(Math.max(...s.values));
  const max = scale.max;
  const { iw, ih } = axes(svg, W, H, M, scale, days);
  const band = iw / days.length;
  const bw = Math.min(24, band - 2);
  const bars = s.values.map((v, i) => {
    const h = (v / max) * ih;
    const x = M.l + band * i + (band - bw) / 2;
    const y = M.t + ih - h;
    const r = Math.min(4, h, bw / 2);
    const d = h <= 0 ? '' : `M${x} ${M.t + ih}V${y + r}Q${x} ${y} ${x + r} ${y}H${x + bw - r}Q${x + bw} ${y} ${x + bw} ${y + r}V${M.t + ih}Z`;
    return el('path', { d, fill: s.color }, svg);
  });
  bindHover(box, svg, W, M, days.length, (i) => {
    bars.forEach((b, k) => b.setAttribute('opacity', i < 0 || k === i ? 1 : 0.55));
    if (i < 0) { tip.hidden = true; return; }
    const r = svg.getBoundingClientRect();
    const x = M.l + band * (i + 0.5);
    const y = M.t + ih - (s.values[i] / max) * ih;
    showTip(tip, (x / W) * r.width, (y / H) * r.height - 10, i === days.length - 1 ? 'Today' : shortDate(days[i]), [{ name: s.values[i] === 1 ? 'game' : 'games', color: s.color, value: fmt(s.values[i]), box: true }]);
  });
}

let resizeT;
window.addEventListener('resize', () => { clearTimeout(resizeT); resizeT = setTimeout(() => { if (auth?.currentUser && body.querySelector('#ch-daily')) load(); }, 250); });

boot().catch((e) => msg(`<p>Couldn’t start: ${e.message}</p>`));
