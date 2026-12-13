import { LocalStore, FirebaseStore, onlineReady } from './store.js';
import { Session, DEFAULTS, newCode, newSecret, pingDots } from './game.js';
import { CampusMap } from './map.js';
import { CAMPUS, ZONES, ZONE_BY_ID, zoneLabel, nearestZone, playArea, isInside, inPlay, shapeRing, shrinkMinOf } from './campus.js';
import { toLL, toXY, dist, simplify, ringArea, bbox } from './geo.js';
import { gps } from './gps.js';
import { Bots, makeBots } from './bots.js';
import { qrSvg, encodeCatch, scanInto } from './qr.js';
import { AUTH_MODE, ALLOWED_EMAIL_DOMAIN, MADE_BY } from './config.js';
import { postReview, alreadyReviewed, fetchWall, summarize } from './review.js';
import { unlockAudio, audioReady, siren } from './audio.js';
import { startTalk, stopTalk, cancelTalk, playClip, isRecording, MAX_MS } from './walkie.js';
import { encodeRoute, decodeRoute, shareImage, ROUTE_COLORS, kmText } from './route.js';
import { cardInfo, drawCard, drawCardStory, drawCardBack, cardFonts, tierColor, tierLabel, GOLD, HOLO } from './card.js';
import { trackVisit, trackPlayer, trackPractice, trackShare, trackGameStart, trackGameEnd, trackGameCancel } from './track.js';

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (ms) => {
  const t = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
};
const vibrate = (p) => { try { navigator.vibrate?.(p); } catch { /* ignore */ } };
const app = $('#app');
const START_XY = ZONE_BY_ID.library ? [ZONE_BY_ID.library.anchor[0] + 10, ZONE_BY_ID.library.anchor[1] + 45] : [0, 0];

const S = {
  local: null,
  online: null,
  session: null,
  store: null,
  screen: null,
  map: null,
  miniMap: null,
  sheet: null,
  cache: {},
  dismissed: {},
  lastPingDrawn: -1,
  followed: false,
  scanAbort: null,
  view: null,
};

// ─── Toasts ───
function toast(msg, kind = '') {
  const t = document.createElement('div');
  t.className = 'toast ' + kind;
  t.textContent = msg;
  $('#toasts').appendChild(t);
  setTimeout(() => t.classList.add('out'), 3600);
  setTimeout(() => t.remove(), 4000);
}

// ─── Theme: day map, or night map for games after dark ───
// Dark by default. The moon/sun button switches and remembers.
function themeNow() {
  return localStorage.getItem('snuhs-theme') === 'day' ? 'day' : 'night';
}
function applyTheme() {
  const t = themeNow();
  document.documentElement.dataset.theme = t;
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', t === 'night' ? '#121018' : '#ffffff');
  document.querySelectorAll('[data-act=theme]').forEach((b) => b.setAttribute('aria-pressed', String(t === 'night')));
}
applyTheme();
const MOON = '<svg viewBox="0 0 24 24"><path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/></svg>';

// ─── Flash: the big band that sweeps across on pings and phase changes ───
function flash(big, small = '', kind = '') {
  let f = $('#flash');
  if (!f) {
    f = document.createElement('div');
    f.id = 'flash';
    f.setAttribute('aria-live', 'assertive');
    document.body.appendChild(f);
  }
  f.className = '';
  f.innerHTML = `<div class="flash-band ${kind}"><span class="flash-big">${esc(big)}</span>${small ? `<span class="flash-small">${esc(small)}</span>` : ''}</div>`;
  void f.offsetWidth;
  f.className = 'show';
  clearTimeout(S.flashT);
  S.flashT = setTimeout(() => { f.className = ''; }, 2300);
}

// A small pill under the top bar: for pings on the seeker's map, so the dots stay in view.
function pill(big, small = '') {
  let f = $('#pill');
  if (!f) {
    f = document.createElement('div');
    f.id = 'pill';
    f.setAttribute('aria-live', 'polite');
    document.body.appendChild(f);
  }
  const top = document.querySelector('.game .top')?.getBoundingClientRect().bottom;
  f.style.top = `${Math.round((top || 110) + 10)}px`;
  f.className = '';
  f.innerHTML = `<span class="pill-dot" aria-hidden="true"></span><b>${esc(big)}</b>${small ? `<span>${esc(small)}</span>` : ''}`;
  void f.offsetWidth;
  f.className = 'show';
  clearTimeout(S.pillT);
  S.pillT = setTimeout(() => { f.className = ''; }, 2600);
}

// Bib numbers: players numbered in the order they joined.
function bibs(v) {
  const order = [...v.list].sort((a, b) => (a.joinedAt || 0) - (b.joinedAt || 0) || (a.uid < b.uid ? -1 : 1));
  return Object.fromEntries(order.map((p, i) => [p.uid, i + 1]));
}
const bib = (p, n) => `<span class="bib bib-${p.role === 'seeker' ? 'seeker' : 'hider'}" aria-hidden="true">${n}</span>`;

// ─── Stores ───
async function getLocal() {
  if (!S.local) {
    S.local = new LocalStore();
    await S.local.init();
  }
  return S.local;
}
async function getOnline() {
  if (!onlineReady()) return getLocal();
  if (!S.online) {
    const st = new FirebaseStore();
    try {
      await st.init();
    } catch (e) {
      console.error(e);
      toast('Could not reach the game server. Check your internet and try again.', 'bad');
      return null;
    }
    S.online = st;
  }
  if (S.online.needsSignIn()) {
    try { await S.online.signInWithGoogle(); } catch (e) { toast(e.message, 'bad'); return null; }
  }
  return S.online;
}

function requireName() {
  const inp = $('#nm');
  const name = (inp?.value || localStorage.getItem('snuhs-name') || '').trim().slice(0, 24);
  if (!name) {
    toast('Add your name first.');
    inp?.focus();
    return null;
  }
  localStorage.setItem('snuhs-name', name);
  return name;
}

function leaveSession() {
  clearInterval(S.heroTimer);
  S.routesOff?.();
  S.routesOff = null;
  closeAllRoutes();
  closeReveal();
  S.endCard = null;
  closeDrawEditor();
  S.lastPhase = undefined;
  S.session?.stop();
  S.session = null;
  S.map?.destroy();
  S.map = null;
  S.miniMap?.destroy();
  S.miniMap = null;
  S.sheet = null;
  S.cache = {};
  S.dismissed = {};
  S.lastPingDrawn = -1;
  S.followed = false;
  S.scanAbort?.abort();
  talkAbort();
  radioQ.length = 0;
  S.radioNow = null;
  S.radioLast = null;
  gps.releaseAwake();
}

// ─── Home ───
// The mode is picked on the start screen. Infection turns the start screen green;
// the lobby and the game keep the usual look.
const MODES = {
  classic: { name: 'Classic', sub: 'Seekers hunt, hiders survive', lede: 'The whole campus is the board. Every few minutes a ping shows exactly where every hider is, and the zone keeps closing in.' },
  infection: { name: 'Infection', sub: 'Get caught, become a seeker', lede: 'Every hider who gets caught turns into a seeker. The hunt grows with every catch, until nobody is left or time runs out.' },
};
const homeMode = () => (localStorage.getItem('snuhs-mode') === 'infection' ? 'infection' : 'classic');
function setHomeMode(mode) {
  localStorage.setItem('snuhs-mode', mode);
  const home = document.querySelector('main.home');
  if (!home) return;
  home.classList.toggle('mode-infection', mode === 'infection');
  home.querySelectorAll('[data-act=home-mode]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.v === mode)));
  $('#lede').textContent = MODES[mode].lede;
  $('#createbtn').textContent = `Create ${mode === 'infection' ? 'an Infection' : 'a Classic'} game`;
}

function renderHome({ joinCode } = {}) {
  leaveSession();
  S.screen = 'home';
  const name = localStorage.getItem('snuhs-name') || '';
  const signin = AUTH_MODE === 'google' && onlineReady()
    ? `<p class="note">Sign in with your @${esc(ALLOWED_EMAIL_DOMAIN)} Google account when you create or join a game.</p>` : '';
  const mode = homeMode();
  app.innerHTML = `
  <main class="home${mode === 'infection' ? ' mode-infection' : ''}">
    <section class="hero">
      <div class="hero-map" id="hero-map"></div>
      <button class="fab hero-theme" data-act="theme" aria-label="Night map" aria-pressed="${themeNow() === 'night'}">${MOON}</button>
      <div class="titleblock">
        <h1>Hide &amp;<br>Seek</h1>
        <p class="tb-sub">An unofficial game for the SNU campus</p>
        <div class="tb-scale" aria-hidden="true">
          <svg viewBox="0 0 16 28" class="north"><path d="M8 0 L15 26 L8 20 L1 26 Z"/></svg>
          <span class="bar" id="scalebar"></span><span>100 m</span>
        </div>
      </div>
    </section>
    <section class="home-panel">
      <p class="lede" id="lede">${MODES[mode].lede}</p>
      <label class="field"><span>Your name</span>
        <input id="nm" maxlength="24" autocomplete="nickname" value="${esc(name)}" placeholder="What others will see"></label>
      ${signin}
      ${IN_APP ? `<p class="note app-note"><b>Open this in ${IS_IOS ? 'Safari' : 'Chrome'} to play.</b> Instagram’s built-in browser often can’t share your location. Tap <b>•••</b> at the top right → <b>Open in external browser</b>.</p>` : ''}
      <div class="mode-pick" role="radiogroup" aria-label="Game mode">
        ${Object.entries(MODES).map(([k, m]) => `<button type="button" role="radio" data-act="home-mode" data-v="${k}" aria-checked="${k === mode}"><b>${m.name}</b><span>${m.sub}</span></button>`).join('')}
      </div>
      <button class="btn primary big" id="createbtn" data-act="create">Create ${mode === 'infection' ? 'an Infection' : 'a Classic'} game</button>
      <form class="join" id="joinf">
        <label class="sr" for="jc">Game code</label>
        <input id="jc" placeholder="Game code" maxlength="5" autocapitalize="characters" autocomplete="off" spellcheck="false" value="${esc(joinCode || '')}">
        <button class="btn">Join</button>
      </form>
      <button class="btn ghost" data-act="practice-open">Practice with bots</button>
      ${onlineReady() ? '<p class="wall-line"><a class="link" href="reviews.html">Read the review wall</a> <span id="wall-sum"></span></p>' : ''}
      ${onlineReady() ? '' : '<p class="note">Online play isn’t connected yet, so new games only work between tabs on this device. Add your Firebase config to <code>js/config.js</code> to play across phones.</p>'}
      <details class="how">
        <summary>How to play</summary>
        <ol>
          <li>The host sets the play area: a circle, the whole campus, or a shape they draw.</li>
          <li>Hiders get a head start. Seekers wait with the map closed.</li>
          <li>Every few minutes a ping shows everyone exactly where each hider is. Seekers also see which way each hider is moving, and hiders see the seekers glow red for 2 seconds.</li>
          <li>The blue zone shrinks every 10 minutes, like Free Fire. Stay outside it too long, or switch off your location, and you’re out.</li>
          <li>Found someone? They show their code, and you scan it or type it in.</li>
          <li>Hiders win if anyone is still hidden when time runs out.</li>
          <li>In Infection mode, every caught hider becomes a seeker.</li>
        </ol>
        <p>Keep the game open with your screen on. Phones stop sharing location when the screen locks.</p>
      </details>
      <p class="made">Made by ${esc(MADE_BY)}</p>
      <p class="credit">Unofficial student project. Not affiliated with or endorsed by Shiv Nadar University.</p>
      <p class="credit">Map data © OpenStreetMap contributors</p>
    </section>
  </main>`;
  fillWallSum();
  const m = new CampusMap($('#hero-map'), { interactive: false });
  S.map = m;
  m.fit(CAMPUS.boundary, 16, { l: -40 });
  $('#scalebar').style.width = Math.round(m.v.s * 100) + 'px';
  // A live-looking demo: a ping lands every few seconds and the zone closes in.
  const DEMO_NAMES = ['Aman', 'Sana', 'Kabir', 'Diya', 'Rohan', 'Meera', 'Arjun', 'Tara'];
  const base = playArea({ area: { type: 'campus' } }, null, 0);
  let demoStep = 0;
  const demoPing = (first) => {
    const r0 = 620;
    const r = r0 * 0.75 ** (demoStep % 4);
    const zc = base.center;
    m.setArea({ ring: base.ring, zone: { c: zc, r, next: demoStep % 4 < 3 ? r * 0.75 : null } }, { hatch: 'soft' });
    demoStep++;
    const pool = first ? ['blockA', 'cricket', 'h3b', 'southh'] : [...ZONES].sort(() => Math.random() - 0.5).map((z) => z.id);
    const picked = [];
    for (const id of pool) {
      const z = ZONE_BY_ID[id];
      if (z && dist(z.anchor, zc) < r * 0.9 && picked.every((q) => dist(q.anchor, z.anchor) > 200)) picked.push(z);
      if (picked.length === 4) break;
    }
    const names = [...DEMO_NAMES].sort(() => Math.random() - 0.5);
    m.setPings(picked.map((z, i) => ({ xy: [z.anchor[0] + 12, z.anchor[1] - 8], label: names[i], fresh: true })), true);
  };
  demoPing(true);
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) S.heroTimer = setInterval(() => demoPing(false), 4200);
  $('#joinf').addEventListener('submit', (e) => {
    e.preventDefault();
    joinGame($('#jc').value);
  });
  $('#jc').addEventListener('input', (e) => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); });
}

// "★ 4.6 from 23 reviews" next to the review wall link (cached for 5 minutes).
async function fillWallSum() {
  if (!onlineReady()) return;
  let sum = null;
  try {
    const c = JSON.parse(sessionStorage.getItem('snuhs-wallsum') || 'null');
    if (c && Date.now() - c.at < 300000) sum = c;
  } catch { /* ignore */ }
  if (!sum) {
    try {
      const list = await fetchWall(200);
      const s = summarize(list);
      sum = { at: Date.now(), n: s.n, avg: s.avg, more: list.length >= 200 };
      sessionStorage.setItem('snuhs-wallsum', JSON.stringify(sum));
    } catch { return; }
  }
  const el = $('#wall-sum');
  if (el && sum.n) el.textContent = `★ ${sum.avg.toFixed(1)} from ${sum.n}${sum.more ? '+' : ''} ${sum.n === 1 ? 'review' : 'reviews'}`;
}

function practiceSheet() {
  openModal(`
    <h2>Practice with bots</h2>
    <p>A 10-minute game on this phone. Bots play the other side. Tap the map to walk around, so you can try it from anywhere.</p>
    <div class="choice">
      <button class="btn primary" data-act="practice" data-role="hider">I’ll hide</button>
      <button class="btn primary" data-act="practice" data-role="seeker">I’ll seek</button>
    </div>
    <button class="btn ghost" data-act="modal-close">Cancel</button>`);
}

// ─── Location help (iPhone users often get stuck here) ───
const UA = navigator.userAgent;
const IS_IOS = /iphone|ipad|ipod/i.test(UA) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const IN_APP = /Instagram|FBAN|FBAV|FB_IAB|Snapchat|Line\/|musical_ly|TikTok/i.test(UA);
const IOS_CHROME = IS_IOS && /CriOS/i.test(UA);
const HELP_LINK = ' <button class="link" data-act="loc-help">How to fix</button>';

function locHelp() {
  const inApp = IN_APP
    ? `<div class="help-box hot"><b>You opened this inside Instagram (or another app).</b> Its built-in browser often can’t share your location. Tap <b>•••</b> at the top right and choose <b>Open in external browser</b>${IS_IOS ? ' (Safari)' : ''}.</div>` : '';
  const iphoneSafari = `<h3>iPhone (Safari)</h3><ol>
      <li>Open <b>Settings → Privacy &amp; Security → Location Services</b> and turn it on.</li>
      <li>In that list, tap <b>Safari Websites</b>. Choose <b>While Using the App</b> and turn on <b>Precise Location</b>.</li>
      <li>Back in Safari, tap the <b>aA</b> button in the address bar → <b>Website Settings</b> → <b>Location</b> → <b>Allow</b>.</li>
      <li>Come back here and tap <b>Try again</b>.</li></ol>`;
  const iphoneChrome = `<h3>iPhone (Chrome)</h3><ol>
      <li>Open <b>Settings → Privacy &amp; Security → Location Services → Chrome</b>.</li>
      <li>Choose <b>While Using the App</b> and turn on <b>Precise Location</b>.</li>
      <li>Come back here and tap <b>Try again</b>.</li></ol>`;
  const android = `<h3>Android</h3><ol>
      <li>Pull down the quick settings and make sure <b>Location</b> is on.</li>
      <li>Tap the icon left of the web address → <b>Permissions</b> → <b>Location</b> → <b>Allow</b>.</li>
      <li>In <b>Settings → Location</b>, turn on <b>Use precise location</b> (or Google Location Accuracy).</li>
      <li>Come back here and tap <b>Try again</b>.</li></ol>`;
  const mine = IS_IOS ? (IOS_CHROME ? iphoneChrome : iphoneSafari) : android;
  const others = IS_IOS ? (IOS_CHROME ? iphoneSafari + android : iphoneChrome + android) : iphoneSafari + iphoneChrome;
  openModal(`
    <h2>Turn on your location</h2>
    <p>The game needs your exact location while you play. Here’s how to allow it on ${IS_IOS ? 'your iPhone' : 'your phone'}:</p>
    ${inApp}
    <div class="help-steps">${mine}</div>
    <details class="help-more"><summary>Using a different phone or browser?</summary>${others}</details>
    <p class="hint">Keep this page open with the screen on while you play. Phones stop sharing location when the screen locks.</p>
    <div class="choice">
      <button class="btn primary" data-act="gps-retry">Try again</button>
      <button class="btn ghost" data-act="modal-close">Close</button>
    </div>`);
}

function openModal(html) {
  closeModal();
  const m = document.createElement('div');
  m.className = 'modal';
  m.innerHTML = `<div class="modal-card" role="dialog" aria-modal="true">${html}</div>`;
  m.addEventListener('click', (e) => { if (e.target === m) closeModal(); });
  document.body.appendChild(m);
  m.querySelector('button')?.focus({ preventScroll: true });
}
function closeModal() { document.querySelector('.modal')?.remove(); }

// ─── Create / join ───
async function joinAs(store, code, name, role) {
  const now = store.now();
  await store.update(`games/${code}/players/${store.uid}`, { name, role, status: 'in', online: true, seen: now, joinedAt: now });
  const sec = await store.get(`games/${code}/secrets/${store.uid}`).catch(() => null);
  if (!sec) await store.set(`games/${code}/secrets/${store.uid}`, newSecret());
  trackPlayer(store);
}

let busy = false;
async function withBusy(fn) {
  if (busy) return;
  busy = true;
  document.body.classList.add('busy');
  try { await fn(); } catch (e) { console.error(e); toast(e.message || 'Something went wrong. Try again.', 'bad'); }
  finally { busy = false; document.body.classList.remove('busy'); }
}

function createGame() {
  return withBusy(async () => {
    const name = requireName();
    if (!name) return;
    const store = await getOnline();
    if (!store) return;
    let code;
    for (let i = 0; i < 6; i++) {
      code = newCode();
      if (!(await store.get(`games/${code}/meta`))) break;
    }
    await store.set(`games/${code}/meta`, { host: store.uid, createdAt: store.now() });
    await store.set(`games/${code}/settings`, { ...DEFAULTS, mode: homeMode() });
    await joinAs(store, code, name, 'seeker');
    enterGame(store, code, false);
  });
}

function joinGame(raw) {
  return withBusy(async () => {
    const code = (raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (code.length !== 5) return toast('Game codes are 5 characters.');
    const name = requireName();
    if (!name) return;
    const store = await getOnline();
    if (!store) return;
    const meta = await store.get(`games/${code}/meta`);
    if (!meta) return toast('No game with that code. Check it and try again.');
    const me = await store.get(`games/${code}/players/${store.uid}`);
    if (!me) {
      if (meta.startAt) return toast('That game has already started. Ask the host to start a new one.');
      await joinAs(store, code, name, 'hider');
    } else await store.update(`games/${code}/players/${store.uid}`, { name, online: true });
    enterGame(store, code, false);
  });
}

function startPractice(role) {
  closeModal();
  return withBusy(async () => {
    const name = requireName() || 'You';
    const store = await getLocal();
    const code = 'P' + newCode().slice(1);
    const now = store.now();
    const ll = toLL(START_XY);
    // Practice: a 350 m circle that shrinks every 3 minutes, so you see the zone close in.
    const settings = { ...DEFAULTS, area: { type: 'circle', lat: +ll.lat.toFixed(6), lng: +ll.lng.toFixed(6), r: 350 }, shrinkMin: 3, hideMin: 1, gameMin: 10, pingMin: 1, grace: 30, offRadarMin: 0, testGps: true };
    const bots = makeBots(role === 'seeker' ? 6 : 5, role === 'seeker' ? 1 : 2, START_XY, now);
    // As a seeker there's nothing to wait for: the bots are already hidden at random
    // spots around campus, and the hunt (with the first ping) starts straight away.
    if (role === 'seeker') {
      const spots = ZONES.filter((z) => dist(z.anchor, START_XY) < 290).map((z) => z.anchor).sort(() => Math.random() - 0.5);
      for (const [id, p] of Object.entries(bots.players)) {
        if (p.role !== 'hider' || !spots.length) continue;
        const a = spots.pop();
        const ang = Math.random() * Math.PI * 2;
        const ll = toLL([a[0] + Math.cos(ang) * 18 * Math.random(), a[1] + Math.sin(ang) * 18 * Math.random()]);
        bots.locs[id] = { lat: ll.lat, lng: ll.lng, acc: 5, t: now };
      }
    }
    const hideEndsAt = role === 'seeker' ? now : now + settings.hideMin * 60000;
    await store.update(`games/${code}`, {
      meta: { host: store.uid, createdAt: now, practice: true, startAt: now, hideEndsAt, endsAt: hideEndsAt + settings.gameMin * 60000 },
      settings,
      players: { ...bots.players, [store.uid]: { name, role, status: 'in', online: true, seen: now, joinedAt: now } },
      secrets: { ...bots.secrets, [store.uid]: newSecret() },
      locs: { ...bots.locs, [store.uid]: { lat: ll.lat, lng: ll.lng, acc: 5, t: now } },
    });
    gps.simulate(START_XY);
    trackPractice(S.online);
    enterGame(store, code, true);
    if (role === 'hider') flash('Go hide', 'Tap the map to walk somewhere', 'hider');
    else flash('Go seek', 'The bots are hidden around campus. Follow the pings', 'seeker');
  });
}

function enterGame(store, code, practice) {
  leaveSession();
  // A real game never inherits the practice walker or an old position.
  if (!practice) gps.useReal();
  S.store = store;
  localStorage.setItem('snuhs-current', JSON.stringify({ code, kind: store.kind, practice }));
  if (location.search) history.replaceState(null, '', location.pathname);
  const session = new Session(store, code, { practice });
  S.session = session;
  if (practice) session.bots = new Bots(session);
  store.update(`games/${code}/players/${store.uid}`, { online: true }).catch(() => {});
  store.onDisconnect(`games/${code}/players/${store.uid}/online`, false);
  session.onChange(route);
  session.onEvent(onGameEvent);
  session.start();
}

async function resume(saved) {
  const store = saved.kind === 'firebase' ? await getOnline() : await getLocal();
  if (!store) return;
  const me = await store.get(`games/${saved.code}/players/${store.uid}`);
  if (!me) { localStorage.removeItem('snuhs-current'); return; }
  if (saved.practice) gps.simulate(START_XY);
  enterGame(store, saved.code, saved.practice);
}

function leaveGame() {
  const s = S.session;
  if (s && s.my && s.phaseNow() === 'lobby' && !s.isHost) s.store.remove(`${s.base}/players/${s.me}`).catch(() => {});
  localStorage.removeItem('snuhs-current');
  gps.stop();
  renderHome();
}

// ─── Location mode ───
function syncLocation(v) {
  const wantSim = v.practice || (v.settings.testGps && localStorage.getItem('snuhs-testloc') === v.code);
  if (wantSim && !gps.state.sim) {
    const mine = v.locs[v.me]?.xy;
    gps.simulate(mine || START_XY);
  } else if (!wantSim && gps.state.sim) gps.useReal();
  else if (!wantSim && gps.state.status === 'idle') gps.start();
}

// ─── Router ───
function route(v) {
  S.view = v;
  if (!S.session) return;
  if (v.loaded.meta && !v.meta) { toast('This game was closed.'); localStorage.removeItem('snuhs-current'); return renderHome(); }
  if (!v.loaded.meta || !v.loaded.settings || !v.loaded.players) return;
  if (!v.my) { toast('You’re no longer in this game.'); localStorage.removeItem('snuhs-current'); return renderHome(); }
  syncLocation(v);
  if (S.lastPhase && S.lastPhase !== v.phase) phaseSplash(S.lastPhase, v);
  S.lastPhase = v.phase;
  if (v.phase === 'lobby') renderLobby(v);
  else if (v.phase === 'ended') renderEnd(v);
  else renderGame(v);
}

function phaseSplash(from, v) {
  const seeker = v.my.role === 'seeker';
  if (v.phase === 'lobby' && from === 'hiding') {
    toast(v.isHost ? 'Start cancelled. Everyone is back in the lobby.' : 'The host cancelled the start. Back to the lobby.');
    vibrate(80);
    return;
  }
  if (v.phase === 'hiding' && !seeker) { flash('Go hide', `${v.settings.hideMin} min head start`, 'hider'); vibrate([120, 60, 120]); }
  if (v.phase === 'seeking') {
    vibrate([200, 80, 200]);
    if (seeker) flash('Go seek', 'Ping 1 is on the map', 'seeker');
    else if (v.my.alive) flash('Seekers are out', 'Ping 1 sent. Stay hidden', 'hider');
  }
}

function setHTML(node, key, html) {
  if (!node || S.cache[key] === html) return false;
  S.cache[key] = html;
  node.innerHTML = html;
  return true;
}

// ─── Lobby ───
const SETTINGS_UI = [
  { k: 'area', label: 'Play area', type: 'seg', opts: [['campus', 'Whole campus'], ['circle', 'Circle'], ['shape', 'Draw it']] },
  { k: 'hideMin', label: 'Head start', type: 'step', min: 1, max: 30, step: 1, unit: 'min' },
  { k: 'gameMin', label: 'Game length', type: 'step', min: 5, max: 180, step: 5, unit: 'min' },
  { k: 'pingMin', label: 'Ping every', type: 'step', min: 1, max: 15, step: 1, unit: 'min' },
  { k: 'shrinkMin', label: 'Zone shrinks every', type: 'seg', opts: [[0, 'Off'], [5, '5 min'], [10, '10 min'], [15, '15 min']], hint: { 0: 'The play area stays the same size.' }, hintElse: 'Like Free Fire: the blue circle shrinks to 75% each time, down to 80 m. The dashed circle shows the next zone.' },
  { k: 'grace', label: 'Time allowed outside', type: 'seg', opts: [[15, '15 s'], [30, '30 s'], [45, '45 s'], [90, '90 s']] },
  { k: 'offRadarMin', label: 'Location off for', type: 'seg', opts: [[0, 'No limit'], [2, '2 min'], [3, '3 min'], [5, '5 min']], hint: { 0: 'Hiders can switch off location without penalty.' }, hintElse: 'Hiders whose location stops updating this long are out.' },
  { k: 'teamVisible', label: 'Hiders see each other', type: 'toggle' },
  { k: 'chat', label: 'Chat', type: 'seg', opts: [['off', 'Off'], ['team', 'Team'], ['all', 'Team + everyone']], hint: { team: 'Tap a quick reply or type your own. Only your side sees it.', all: 'Team chat, plus an Everyone chat where both sides can talk.' } },
  { k: 'walkie', label: 'Seeker walkie-talkie', type: 'toggle', hint: { true: 'Seekers hold Talk to send a voice message to other seekers. It plays out loud, so a hider nearby might hear it.' } },
  { k: 'hunterFlash', label: 'Hiders see seekers at pings', type: 'toggle', hint: { true: 'At every ping, hiders see where the seekers are for 2 seconds, glowing red.' } },
  { k: 'heading', label: 'Seekers see hiders’ direction', type: 'toggle', hint: { true: 'Seekers see an arrow showing which way each hider is moving. Not where they are, just the direction.' } },
  { k: 'siren', label: 'Siren on every ping', type: 'toggle', hint: { true: 'Hiders’ phones play an arcade alarm at pings. Hiders: keep your volume up.' } },
  { k: 'mode', label: 'Mode', type: 'seg', opts: [['classic', 'Classic'], ['infection', 'Infection']], hint: { infection: 'Caught hiders switch sides and start seeking.' } },
  { k: 'testGps', label: 'Allow test location', type: 'toggle', hint: { true: 'Players can tap the map to move instead of using GPS. For trying things out, not real games.' } },
];

function settingValue(st, k) {
  if (k === 'area') return st.area?.type || 'campus';
  if (k === 'chat' && st.chat === 'quick') return 'team'; // games made before typing was always on
  if (k === 'walkie' || k === 'hunterFlash' || k === 'heading') return st[k] !== false;
  if (k === 'shrinkMin') return shrinkMinOf(st);
  return st[k];
}

const MAIN_RULES = ['area', 'shrinkMin', 'hideMin', 'gameMin', 'pingMin', 'mode'];

function settingsHTML(st, editable) {
  const main = SETTINGS_UI.filter((u) => MAIN_RULES.includes(u.k));
  const more = SETTINGS_UI.filter((u) => !MAIN_RULES.includes(u.k));
  return settingRows(main, st, editable)
    + `<button type="button" class="more-rules" data-act="more-rules" aria-expanded="${!!S.moreRules}">${S.moreRules ? 'Fewer rules' : `More rules (${more.length})`}</button>`
    + (S.moreRules ? settingRows(more, st, editable) : '');
}

function settingRows(list, st, editable) {
  const dis = editable ? '' : ' disabled';
  return list.map((u) => {
    const val = settingValue(st, u.k);
    let ctl = '';
    if (u.type === 'seg') {
      ctl = `<div class="seg" role="group" aria-label="${esc(u.label)}">${u.opts.map(([o, l]) => `<button type="button" data-act="set" data-k="${u.k}" data-v="${o}" aria-pressed="${String(val) === String(o)}"${dis}>${esc(l)}</button>`).join('')}</div>`;
    } else if (u.type === 'step') {
      ctl = `<div class="stepper"><button type="button" data-act="step" data-k="${u.k}" data-d="-${u.step}" aria-label="Less"${dis}${val <= u.min ? ' disabled' : ''}>−</button><output>${val} ${u.unit}</output><button type="button" data-act="step" data-k="${u.k}" data-d="${u.step}" aria-label="More"${dis}${val >= u.max ? ' disabled' : ''}>+</button></div>`;
    } else {
      ctl = `<button type="button" class="switch" role="switch" aria-label="${esc(u.label)}" aria-checked="${!!val}" data-act="set" data-k="${u.k}" data-v="${!val}"${dis}><span></span></button>`;
    }
    const hint = u.hint?.[String(val)] ?? (u.hintElse && !(String(val) in (u.hint || {})) ? u.hintElse : '');
    const extra = u.k === 'area' && val === 'shape'
      ? `<div class="radius"><p class="hint">${editable ? 'Your hand-drawn area. Players outside the purple line are out.' : 'The host drew the play area.'}</p>${editable ? '<button type="button" class="btn" data-act="draw-open">Redraw</button>' : ''}</div>`
      : u.k === 'area' && val === 'circle'
      ? `<div class="radius"><label for="rad">Radius</label><input id="rad" type="range" min="100" max="1000" step="25" value="${st.area.r || 500}"${dis} data-k="radius"><output>${st.area.r || 500} m</output></div>
         <p class="hint">${editable ? 'Tap the map to move the centre.' : 'The host is setting the circle.'}</p>` : '';
    return `<div class="set-row set-${u.type}"><div class="set-l"><span>${esc(u.label)}</span>${hint ? `<small>${esc(hint)}</small>` : ''}</div>${ctl}</div>${extra}`;
  }).join('');
}

function renderLobby(v) {
  if (S.screen !== 'lobby') {
    S.cache = {};
    S.map?.destroy();
    S.map = null;
    S.screen = 'lobby';
    app.innerHTML = `
    <main class="lobby">
      <h1 class="sr">Game lobby</h1>
      <header class="lobby-head">
        <button class="btn text" data-act="leave">Leave</button>
        <div class="code-block">
          <span class="code-cap">Game code</span>
          <span class="code" id="lcode"></span>
        </div>
        <button class="btn" data-act="share">Invite</button>
      </header>
      <section class="lobby-map"><div id="mini"></div><p class="map-cap" id="mapcap"></p></section>
      <section class="block"><div class="block-h"><h2>Players</h2><span id="pcount"></span></div><div id="plist"></div><div id="shuffle"></div></section>
      <section class="block"><div class="block-h"><h2>Rules</h2><span id="setwho"></span></div><div id="settings" class="settings"></div></section>
      <div class="lobby-foot" id="lfoot"></div>
    </main>`;
    S.miniMap = new CampusMap($('#mini'));
    S.miniMap.onTap((xy) => {
      const vv = S.view;
      if (vv?.isHost && vv.settings.area?.type === 'circle') {
        const ll = toLL(xy);
        S.session.store.set(`${S.session.base}/settings/area`, { ...vv.settings.area, lat: +ll.lat.toFixed(6), lng: +ll.lng.toFixed(6) });
      } else if (gps.state.sim) gps.walkTo(xy);
    });
    app.querySelector('#settings').addEventListener('input', (e) => {
      if (e.target.dataset.k === 'radius') e.target.nextElementSibling.textContent = e.target.value + ' m';
    });
    app.querySelector('#settings').addEventListener('change', (e) => {
      if (e.target.dataset.k === 'radius') {
        const a = S.view.settings.area;
        S.session.store.set(`${S.session.base}/settings/area`, { ...a, r: +e.target.value });
      }
    });
  }
  $('#lcode').textContent = v.code;
  const players = [...v.list].sort((a, b) => (a.role === b.role ? a.joinedAt - b.joinedAt : a.role === 'seeker' ? -1 : 1));
  const nums = bibs(v);
  $('#pcount').textContent = `${v.seekers.length} seeking, ${v.list.length - v.seekers.length} hiding`;
  setHTML($('#plist'), 'plist', `<ul class="plist">${players.map((p) => `
      <li class="${p.online === false ? 'off' : ''}">
        ${bib(p, nums[p.uid])}
        <span class="pname">${esc(p.name)}${p.uid === v.me ? ' <em>you</em>' : ''}${p.uid === v.meta.host ? ' <em>host</em>' : ''}</span>
        ${v.isHost ? `<button class="chip" data-act="role" data-uid="${p.uid}" data-role="${p.role === 'seeker' ? 'hider' : 'seeker'}">${p.role === 'seeker' ? 'Seeker' : 'Hider'}</button>` : `<span class="chip static">${p.role === 'seeker' ? 'Seeker' : 'Hider'}</span>`}
        ${v.isHost && p.uid !== v.me ? `<button class="x" data-act="kick" data-uid="${p.uid}" aria-label="Remove ${esc(p.name)}">×</button>` : ''}
      </li>`).join('')}</ul>`);
  setHTML($('#shuffle'), 'shuffle', v.isHost && v.list.length > 2
    ? `<div class="shuffle"><span>Pick seekers at random</span><div class="stepper"><button data-act="shuf-n" data-d="-1" aria-label="Fewer seekers">−</button><output id="shufn">${S.shufN || 1}</output><button data-act="shuf-n" data-d="1" aria-label="More seekers">+</button></div><button class="btn" data-act="shuffle">Shuffle</button></div>` : '');
  $('#setwho').textContent = v.isHost ? 'You set these' : 'Set by the host';
  setHTML($('#settings'), 'settings', settingsHTML(v.settings, v.isHost));

  // Mini map
  const area = playArea(v.settings, null, v.now);
  S.miniMap.setArea(area);
  const a = v.settings.area;
  if (a?.type === 'shape' && S.cache.fitKey !== 's' + (a.pts || []).join()) {
    S.cache.fitKey = 's' + (a.pts || []).join();
    S.miniMap.fit(area.ring, 16);
  } else if (a?.type === 'circle' && S.cache.fitKey !== 'c' + a.lat + a.r) {
    S.cache.fitKey = 'c' + a.lat + a.r;
    S.miniMap.fit(area.ring, 16);
  } else if (a?.type !== 'circle' && a?.type !== 'shape' && S.cache.fitKey !== 'campus') {
    S.cache.fitKey = 'campus';
    S.miniMap.fit(CAMPUS.boundary, 12);
  }
  const marks = [];
  if (gps.state.xy) marks.push({ id: 'me', xy: gps.state.xy, kind: 'me', acc: gps.state.sim ? 0 : gps.state.acc });
  S.miniMap.setMarkers(marks);
  $('#mapcap').innerHTML = locationLine(v) + (v.settings.siren && v.my.role === 'hider'
    ? ' <br>Siren is on. <button class="link" data-act="test-siren">Test your siren</button>' : '');

  const hiders = v.list.length - v.seekers.length;
  const can = v.seekers.length > 0 && hiders > 0;
  setHTML($('#lfoot'), 'lfoot', v.isHost
    ? `<button class="btn primary big" data-act="start"${can ? '' : ' disabled'}>Start the game</button><p class="hint">${can ? `Hiders get ${v.settings.hideMin} min to hide once you start.` : 'You need at least one seeker and one hider.'}</p>`
    : `<p class="waiting">Waiting for the host to start. Keep this screen open.</p>`);
}

// ─── Draw the play area by hand ───
function openDrawEditor() {
  const v = S.view;
  if (!v?.isHost) return;
  closeDrawEditor();
  const wrap = document.createElement('div');
  wrap.className = 'drawer';
  wrap.setAttribute('role', 'dialog');
  wrap.setAttribute('aria-label', 'Draw the play area');
  wrap.innerHTML = `
    <header class="drawer-head">
      <h2>Draw the play area</h2>
      <p>Drag one finger around the area you want. Two fingers move and zoom the map.</p>
    </header>
    <div class="drawer-map" id="drawmap"></div>
    <footer class="drawer-foot">
      <button class="btn text" data-act="draw-cancel">Cancel</button>
      <span class="drawer-info" id="drawinfo">Nothing drawn yet</span>
      <button class="btn primary" id="drawsave" data-act="draw-save" disabled>Use this area</button>
    </footer>`;
  document.body.appendChild(wrap);
  const m = new CampusMap(wrap.querySelector('#drawmap'));
  S.drawMap = m;
  S.drawRing = null;
  const describe = (ring) => {
    const b = bbox(ring);
    const r10 = (x) => Math.max(10, Math.round(x / 10) * 10);
    $('#drawinfo').textContent = `About ${r10(b.w)} × ${r10(b.h)} m`;
    $('#drawsave').disabled = false;
  };
  const cur = v.settings.area;
  if (cur?.type === 'shape' && cur.pts?.length >= 6) {
    S.drawRing = shapeRing(cur.pts);
    m.setArea({ ring: S.drawRing, next: null });
    describe(S.drawRing);
  }
  if (gps.state.xy) m.setMarkers([{ id: 'me', xy: gps.state.xy, kind: 'me' }]);
  m.setDrawMode(true, (stroke) => {
    let eps = 3;
    let ring = simplify(stroke, eps);
    while (ring.length > 80) { eps *= 1.6; ring = simplify(stroke, eps); }
    if (ring.length > 3 && dist(ring[0], ring[ring.length - 1]) < 2) ring = ring.slice(0, -1);
    if (ring.length < 3 || Math.abs(ringArea(ring)) < 2500) {
      toast('That’s too small. Draw a bigger loop around the area.');
      return;
    }
    S.drawRing = ring;
    m.setArea({ ring, next: null });
    describe(ring);
    vibrate(30);
  });
}

function closeDrawEditor() {
  S.drawMap?.destroy();
  S.drawMap = null;
  S.drawRing = null;
  document.querySelector('.drawer')?.remove();
}


function locationLine(v) {
  const st = gps.state;
  const testOk = v.settings.testGps && !v.practice;
  const toggle = testOk ? ` <button class="link" data-act="testloc">${st.sim ? 'Use real GPS' : 'Use test location'}</button>` : '';
  if (st.sim) return `Test location: tap the map to walk.${toggle}`;
  if (st.status === 'denied') return `Location is blocked.${HELP_LINK}${toggle}`;
  if (st.status === 'unavailable') return `Can’t get your location. Go outside or check that location is on.${HELP_LINK}${toggle}`;
  if (st.status === 'ok') {
    const inside = inPlay(st.xy, playArea(v.settings, null, v.now));
    const z = nearestZone(st.xy);
    const q = gps.quality();
    const accTxt = q === 'approx' ? ` <b>Your phone is only sharing an approximate location, so other players can’t see you yet.</b>${HELP_LINK}`
      : q === 'weak' ? ` GPS is weak (±${Math.round(st.acc)} m). Step outside for a better fix.`
      : ` GPS ±${Math.round(st.acc)} m.`;
    return `You’re ${z.inside ? 'at' : 'near'} ${esc(z.zone.name)}, ${inside ? 'inside' : 'outside'} the play area.${accTxt}${toggle}`;
  }
  return `<button class="link" data-act="gps">Allow location</button> so the game can see where you are.${IS_IOS || IN_APP ? HELP_LINK.replace('How to fix', 'Trouble on iPhone?') : ''}${toggle}`;
}

// ─── Game ───
function mountGame() {
  S.cache = {};
  S.miniMap?.destroy();
  S.miniMap = null;
  S.map?.destroy();
  S.screen = 'game';
  app.innerHTML = `
  <main class="game" id="game">
    <h1 class="sr">Game map</h1>
    <div class="map-wrap" id="gmap"></div>
    <div class="top">
      <header class="hud" id="hud">
        <div class="hud-top"><span class="hud-label" id="hlabel"></span><span class="hud-timer" id="htimer"></span></div>
        <div class="hud-sub" id="hsub"></div>
      </header>
      <div class="warn" id="warn" role="status" hidden></div>
      <div class="radio" id="radio" role="status" hidden></div>
    </div>
    <div class="pstrip" id="pstrip"></div>
    <div class="fabs">
      <button class="fab" data-act="locate" aria-label="Centre on me"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 1v5M12 18v5M1 12h5M18 12h5"/></svg></button>
      <button class="fab" data-act="theme" aria-label="Night map" aria-pressed="${themeNow() === 'night'}">${MOON}</button>
    </div>
    <div class="ptt-wrap" id="ptt"></div>
    <nav class="dock" id="dock"></nav>
    <div class="sheet" id="sheet" hidden></div>
    <div class="cover" id="cover" hidden></div>
  </main>`;
  S.map = new CampusMap($('#gmap'));
  S.map.onTap((xy) => { if (gps.state.sim) gps.walkTo(xy); });
  S.map.enableKeyboard((xy) => { if (gps.state.sim) gps.walkTo(xy); });
  gps.keepAwake();
}

function renderGame(v) {
  if (S.screen !== 'game') mountGame();
  const my = v.my;
  const isSeeker = my.role === 'seeker';
  const spectator = !isSeeker && !my.alive;
  const now = v.now;

  // HUD
  let label;
  let timer;
  if (v.phase === 'hiding') {
    label = isSeeker ? 'Seekers wait' : 'Head start';
    timer = v.meta.hideEndsAt - now;
  } else {
    label = spectator ? 'You’re out' : isSeeker ? 'Seek' : 'Stay hidden';
    timer = v.meta.endsAt - now;
  }
  setHTML($('#hlabel'), 'hlabel', `<span class="role-mark ${isSeeker ? 'rm-seeker' : 'rm-hider'}" aria-hidden="true"></span>${esc(label)}`);
  const tEl = $('#htimer');
  tEl.textContent = fmt(timer);
  tEl.classList.toggle('urgent', timer < 60000);
  const subs = [];
  if (gps.state.sim && !spectator && !(isSeeker && v.phase === 'hiding')) subs.push('<b>Tap the map to walk</b>');
  if (v.phase === 'hiding') subs.push(isSeeker ? 'Map opens when hiders are done' : 'Seekers start looking at 0:00');
  else if (v.nextPing) {
    const left = v.nextPing - now;
    const frac = Math.max(0, Math.min(1, left / (v.settings.pingMin * 60000)));
    subs.push(`<svg class="pring" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="7.5" class="pring-bg"/><circle cx="10" cy="10" r="7.5" class="pring-fg" pathLength="100" stroke-dasharray="100" stroke-dashoffset="${(100 * (1 - frac)).toFixed(1)}"/></svg>Next ping <b>${fmt(left)}</b>`);
  }
  else subs.push('No more pings');
  const zone = v.area?.zone;
  if (zone && v.phase !== 'lobby') {
    if (zone.closing) subs.push('<b class="zone-hot">Zone closing in</b>');
    else if (zone.next && zone.nextAt) subs.push(`<span class="zone-dot" aria-hidden="true"></span>Zone ${Math.round(zone.r)} m → ${Math.round(zone.next)} m in <b>${fmt(zone.nextAt - now)}</b>`);
    else subs.push(`<span class="zone-dot" aria-hidden="true"></span>Zone ${Math.round(zone.r)} m${zone.min ? ', final' : ''}`);
  }
  const totalH = v.list.filter((p) => p.role === 'hider' || p.caughtBy).length;
  subs.push(`<b>${v.alive.length}</b> of ${totalH} hiders left`);
  setHTML($('#hsub'), 'hsub', subs.map((s) => `<span>${s}</span>`).join(''));

  // Out-of-bounds warning
  const warn = $('#warn');
  if (my.alive && v.outSince && v.phase === 'seeking') {
    const left = v.settings.grace * 1000 - (now - v.outSince);
    warn.hidden = false;
    if (setHTML(warn, 'warn', `<b>You’re outside the ${v.area?.zone ? 'zone' : 'play area'}.</b> Get back inside ${v.area?.zone ? 'the blue circle' : 'the purple line'} within ${v.settings.grace} seconds or you’re out. <span class="t" aria-hidden="true"></span>`)) delete S.cache.warnT;
    warn.querySelector('.t').textContent = fmt(left);
    $('#game').classList.add('oob');
  } else if (my.alive && gps.state.xy && v.area && !inPlay(gps.state.xy, v.area) && v.phase === 'hiding') {
    warn.hidden = false;
    setHTML(warn, 'warn', `<b>You’re outside the play area.</b> Get inside ${v.area.zone ? 'the blue circle' : 'the purple line'} before seeking starts.`);
    $('#game').classList.remove('oob');
  } else if (my.alive && !isSeeker && v.settings.siren && !audioReady()) {
    warn.hidden = false;
    setHTML(warn, 'warn', '<b>Tap the screen once</b> so your siren can play at pings.');
    $('#game').classList.remove('oob');
  } else if (gps.state.status === 'denied' || gps.state.status === 'unavailable') {
    warn.hidden = false;
    setHTML(warn, 'warn', gps.state.status === 'denied'
      ? '<b>Location is blocked.</b> The game can’t see where you are.' + HELP_LINK
      : '<b>No location yet.</b> Step outside or check that location is on.' + HELP_LINK);
    $('#game').classList.remove('oob');
  } else if (gps.quality() === 'approx' && !spectator) {
    warn.hidden = false;
    setHTML(warn, 'warn', `<b>Your phone is only sharing an approximate location</b> (±${Math.round(gps.state.rawAcc)} m). The game keeps your last precise spot and won’t count you out until it’s fixed.${HELP_LINK}`);
    $('#game').classList.remove('oob');
  } else if (gps.quality() === 'stale' && !spectator) {
    warn.hidden = false;
    setHTML(warn, 'warn', '<b>GPS signal lost.</b> Keep this page open with the screen on, and step out from under roofs.');
    $('#game').classList.remove('oob');
  } else {
    warn.hidden = true;
    S.cache.warn = '';
    $('#game').classList.remove('oob');
  }

  // Map layers
  S.map.setArea(v.area, { showNext: true });
  const markers = [];
  for (const [uid, l] of Object.entries(v.locs)) {
    const p = v.list.find((x) => x.uid === uid);
    if (!p) continue;
    if (v.practice) {
      // In practice you see what you'd see in real life: people close by.
      const d = gps.state.xy ? dist(l.xy, gps.state.xy) : Infinity;
      if (isSeeker && p.role === 'seeker') markers.push({ id: uid, xy: l.xy, kind: 'seeker', label: p.name });
      else if (isSeeker && p.alive && d < 20) markers.push({ id: uid, xy: l.xy, kind: 'spotted', label: p.name });
      else if (!isSeeker && p.alive && v.settings.teamVisible) markers.push({ id: uid, xy: l.xy, kind: 'mate', label: p.name });
      continue;
    }
    if (isSeeker && p.role === 'seeker') markers.push({ id: uid, xy: l.xy, kind: 'seeker', label: p.name });
    else if (!isSeeker && p.alive) markers.push({ id: uid, xy: l.xy, kind: 'mate', label: p.name });
  }
  if (gps.state.sim && gps.target) markers.push({ id: 'target', xy: gps.target, kind: 'target' });
  if (gps.state.xy) markers.push({ id: 'me', xy: gps.state.xy, kind: 'me', acc: gps.state.sim ? 0 : gps.state.acc });
  S.map.setMarkers(markers);
  if (!S.followed && gps.state.xy) {
    S.followed = true;
    S.map.centerOn(gps.state.xy, Math.max(S.map.fitScale * 2.2, 1.1));
  }

  // Pings: everyone sees the hiders' exact spots from the latest ping.
  // (Seekers' own positions are never shown to hiders.)
  const pd = v.ping ? pingDots(v) : null;
  const pingAt = v.ping ? v.meta.hideEndsAt + v.ping.k * v.settings.pingMin * 60000 : 0;
  const fresh = !!v.ping && now - pingAt < 10000;
  // Seekers also see which way each pinged hider is moving right now (never hiders).
  const dirOf = (uid) => {
    const h = isSeeker && v.settings.heading !== false ? v.hd?.[uid] : null;
    return h && h.m && now - h.t < 30000 ? h.b : null;
  };
  const items = pd ? pd.dots.map((d) => ({ id: d.uid, xy: d.xy, label: d.uid === v.me ? 'You' : d.name, fresh, dir: dirOf(d.uid) })) : [];
  // Redraw the pings only when the ping itself changes; direction changes just turn the
  // chevrons, so the ripples aren't restarted every time someone changes direction.
  const pingKey = (v.ping?.k ?? -1) + ':' + fresh + JSON.stringify(items.map((i) => [i.label, Math.round(i.xy[0]), Math.round(i.xy[1])]));
  const dirKey = JSON.stringify(items.map((i) => (i.dir == null ? null : Math.round(i.dir / 10) * 10)));
  if (pingKey !== S.cache.pingKey) {
    const reset = (v.ping?.k ?? -1) !== S.lastPingDrawn;
    S.lastPingDrawn = v.ping?.k ?? -1;
    S.cache.pingKey = pingKey;
    S.cache.dirKey = dirKey;
    // A new ping starts over; a late report just adds that hider's spot (with its own ripple).
    S.map.setPings(items, fresh, reset);
  } else if (dirKey !== S.cache.dirKey) {
    S.cache.dirKey = dirKey;
    S.map.setPingDirs(items);
  }
  let strip = '', stripHead = '';
  if (pd && v.phase === 'seeking') {
    const ago = Math.max(0, Math.floor((now - pingAt) / 1000));
    const near = (d) => { const z = nearestZone(d.xy); return (z.inside ? 'at ' : 'near ') + z.zone.name; };
    stripHead = `<span class="ps-h">Ping ${v.ping.k + 1}${fresh ? '' : ` · ${ago < 60 ? ago + 's' : Math.floor(ago / 60) + 'm'} ago`}</span>`;
    strip = pd.dots.map((d) => {
        const dir = dirOf(d.uid);
        const head = isSeeker && v.settings.heading !== false ? (dir != null ? `, heading ${compass(dir)}` : ', standing still') : '';
        return `<button class="ps" data-act="goto" data-x="${d.xy[0].toFixed(1)}" data-y="${d.xy[1].toFixed(1)}"><b>${esc(d.uid === v.me ? 'You' : d.name)}</b> ${esc(near(d) + head)}</button>`;
      }).join('')
      + (pd.missing ? `<span class="ps off"><b>${pd.missing}</b> off radar</span>` : '')
      + (!pd.dots.length && !pd.missing ? '<span class="ps">No hiders left</span>' : '');
  } else if (!isSeeker && my.alive && v.phase === 'seeking') {
    stripHead = '<span class="ps-h">Next ping shows everyone your exact spot</span>';
    strip = (v.settings.heading !== false ? '<span class="ps">Seekers can see which way you’re moving</span>' : '');
  }
  // The "Ping 2 · 13s ago" label ticks every second; change only that label so the hider
  // buttons beside it aren't rebuilt (rebuilding them every second made the strip blink
  // and could swallow a tap).
  const pst = $('#pstrip');
  if (pst && S.cache.pstrip === strip && S.cache.pstripHead !== stripHead && stripHead && pst.firstElementChild?.classList.contains('ps-h')) {
    pst.firstElementChild.outerHTML = stripHead;
    S.cache.pstripHead = stripHead;
  } else if (pst && (S.cache.pstrip !== strip || S.cache.pstripHead !== stripHead)) {
    S.cache.pstrip = strip;
    S.cache.pstripHead = stripHead;
    pst.innerHTML = stripHead + strip;
  }

  // Dock
  const chatOn = v.settings.chat !== 'off' && !spectator;
  const unread = chatOn ? unreadCount(v) : 0;
  const btns = [];
  if (isSeeker && v.phase === 'seeking') btns.push(`<button class="btn primary" data-act="sheet" data-s="catch">${v.practice ? 'Tag' : 'Catch'}</button>`);
  if (v.isHost && v.phase === 'hiding' && !v.practice) btns.push('<button class="btn danger" data-act="cancel-start">Cancel start</button>');
  if (!isSeeker && my.alive) btns.push('<button class="btn primary" data-act="sheet" data-s="code">My catch code</button>');
  if (chatOn) btns.push(`<button class="btn" data-act="sheet" data-s="chat">Chat${unread ? ` <span class="badge">${unread}</span>` : ''}</button>`);
  btns.push('<button class="btn" data-act="sheet" data-s="players">Players</button>');
  setHTML($('#dock'), 'dock', btns.join(''));

  // Walkie-talkie: seekers only, while seeking.
  S.talkOn = isSeeker && !spectator && v.phase === 'seeking' && v.settings.walkie !== false;
  if (!S.talkOn && S.talk) talkAbort();
  renderTalk();
  renderRadio();

  // Cover screens
  let cover = '';
  if (isSeeker && v.phase === 'hiding') {
    cover = `<div class="cover-card wait"><p class="cover-cap">Hiders are hiding</p><p class="cover-timer">${fmt(v.meta.hideEndsAt - now)}</p><p>Stay where you are and keep your eyes off the map. It opens when the head start ends.</p>${v.isHost && !v.practice ? '<button class="btn danger big" data-act="cancel-start">Cancel start</button><p class="hint">Sends everyone back to the lobby so you can fix teams or rules.</p>' : ''}</div>`;
  } else if (!isSeeker && !my.alive && !S.dismissed.out) {
    const by = my.caughtBy ? v.list.find((p) => p.uid === my.caughtBy)?.name || 'a seeker' : null;
    const msg = my.status === 'out' ? 'You stayed outside the play area too long.'
      : my.status === 'offradar' ? 'Your location stopped updating for too long.'
      : `Caught by ${esc(by)}.`;
    cover = `<div class="cover-card"><p class="cover-cap">You’re out</p><p class="cover-big">${msg}</p><p>You can keep watching the pings until the game ends.</p><button class="btn primary big" data-act="dismiss" data-k="out">Keep watching</button></div>`;
  } else if (isSeeker && my.caughtBy && !S.dismissed.infected) {
    const by = v.list.find((p) => p.uid === my.caughtBy)?.name || 'a seeker';
    cover = `<div class="cover-card"><p class="cover-cap">Caught by ${esc(by)}</p><p class="cover-big">You’re a seeker now.</p><p>Infection mode: help find the rest.</p><button class="btn primary big" data-act="dismiss" data-k="infected">Start seeking</button></div>`;
  }
  const cv = $('#cover');
  cv.hidden = !cover;
  setHTML(cv, 'cover', cover);

  if (S.sheet) renderSheet(v);
}

function unreadCount(v) {
  let n = 0;
  const seen = +(localStorage.getItem('snuhs-chatseen-' + v.code) || 0);
  for (const msgs of Object.values(v.chat)) for (const m of Object.values(msgs || {})) if (m.t > seen && m.uid !== v.me) n++;
  return n;
}

const COMPASS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
const compass = (deg) => COMPASS[Math.round((((deg % 360) + 360) % 360) / 45) % 8];

// ─── Walkie-talkie ───
// Hold the button to talk and let go to send. A quick tap starts recording
// instead, and a second tap sends (this is also how it works with a keyboard).
const MIC = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="2.5" width="6" height="12" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3.5M8.5 21.5h7"/></svg>';
const radioQ = [];
let radioBusy = false;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function talkState() {
  const st = S.talk;
  const secs = st === 'live' ? Math.min(MAX_MS / 1000, Math.floor((performance.now() - S.talkLiveAt) / 1000)) : 0;
  return {
    cls: 'ptt' + (st ? ' ' + st : ''),
    label: !st ? 'Hold to talk' : st === 'starting' ? 'Opening mic…' : S.talkMode === 'toggle' ? `Tap to send · ${secs}s` : `Talking · ${secs}s`,
    aria: st === 'live' ? 'Recording for seekers. Press to send.' : 'Walkie-talkie to seekers. Press to start talking.',
    pressed: String(st === 'live'),
  };
}

function renderTalk() {
  const w = $('#ptt');
  if (!w) return;
  if (!S.talkOn) { setHTML(w, 'ptt', ''); return; }
  const t = talkState();
  const b = w.querySelector('[data-ptt]');
  if (!b) {
    setHTML(w, 'ptt', `<button type="button" class="${t.cls}" data-ptt data-act="talk-key" aria-label="${t.aria}" aria-pressed="${t.pressed}">${MIC}<span>${t.label}</span></button>`);
    return;
  }
  // Update in place, so a keyboard user's focus stays on the button.
  if (b.className !== t.cls) b.className = t.cls;
  if (b.getAttribute('aria-label') !== t.aria) b.setAttribute('aria-label', t.aria);
  if (b.getAttribute('aria-pressed') !== t.pressed) b.setAttribute('aria-pressed', t.pressed);
  const span = b.querySelector('span');
  if (span.textContent !== t.label) span.textContent = t.label;
}

async function talkPress(fromKey) {
  if (S.talk === 'live' && S.talkMode === 'toggle') return talkFinish();
  if (S.talk) return;
  S.talk = 'starting';
  S.talkDownAt = performance.now();
  S.talkMode = 'hold';
  S.talkUp = !!fromKey;
  renderTalk();
  try {
    await startTalk(() => talkFinish());
  } catch (e) {
    S.talk = null;
    renderTalk();
    toast(/NotAllowed|Security/.test(e.name) ? 'The microphone is blocked. Allow it for this site in your browser settings.' : 'The walkie-talkie can’t use a microphone on this device.', 'bad');
    return;
  }
  if (S.talk !== 'starting') { cancelTalk(); return; }
  S.talk = 'live';
  S.talkLiveAt = performance.now();
  // Let go while the mic was opening (or used the keyboard): keep recording until the next tap.
  if (S.talkUp) S.talkMode = 'toggle';
  vibrate(25);
  renderTalk();
  clearInterval(S.talkTick);
  S.talkTick = setInterval(renderTalk, 500);
}

function talkRelease() {
  if (S.talk === 'starting') { S.talkUp = true; return; }
  if (S.talk !== 'live' || S.talkMode !== 'hold') return;
  if (performance.now() - S.talkDownAt < 400) { S.talkMode = 'toggle'; renderTalk(); return; }
  talkFinish();
}

async function talkFinish() {
  if (S.talk !== 'live') return;
  clearInterval(S.talkTick);
  const clip = stopTalk();
  S.talk = null;
  renderTalk();
  if (!clip) return toast('Too short. Hold the button while you speak.');
  if (S.view?.practice) {
    toast('Radio check: this is how other seekers hear you.');
    radioQ.push({ name: 'You', d: clip.d, ms: clip.ms });
    playRadio();
    return;
  }
  try {
    await S.session.sendRadio(clip);
    vibrate([20, 40, 20]);
    toast('Sent to the other seekers.');
  } catch (e) {
    console.warn(e);
    toast('Couldn’t send that. Check your connection.', 'bad');
  }
}

function talkAbort() {
  clearInterval(S.talkTick);
  if (isRecording()) cancelTalk();
  S.talk = null;
}

function renderRadio() {
  const el = $('#radio');
  if (!el) return;
  let html = '';
  if (S.radioNow) html = `<span class="rbars" aria-hidden="true"><i></i><i></i><i></i></span><span><b>${esc(S.radioNow.name)}</b> on the walkie</span>`;
  else if (S.radioLast) html = `<span class="rdot" aria-hidden="true"></span><span><b>${esc(S.radioLast.name)}</b> · ${Math.max(1, Math.round(S.radioLast.ms / 1000))}s</span><button type="button" class="link" data-act="radio-replay">Replay</button>`;
  el.hidden = !html;
  setHTML(el, 'radio', html);
}

// Incoming clips play one after another, never over the top of your own talking.
async function playRadio() {
  if (radioBusy) return;
  radioBusy = true;
  while (radioQ.length) {
    while (S.talk) await sleep(250);
    const c = radioQ.shift();
    if (!c) break;
    S.radioNow = c;
    S.radioLast = null;
    renderRadio();
    vibrate(30);
    if (!audioReady()) toast(`${c.name} sent a walkie message. Tap the screen once, then Replay.`);
    await playClip(c.d);
    S.radioNow = null;
    S.radioLast = c;
    renderRadio();
  }
  radioBusy = false;
  clearTimeout(S.radioLastTimer);
  S.radioLastTimer = setTimeout(() => { if (!radioBusy) { S.radioLast = null; renderRadio(); } }, 20000);
}

// ─── Sheets ───
const QUICK = {
  h: ['Seeker near me', 'Moving now', 'I’m safe', 'Need a new spot', 'Going quiet'],
  s: ['Heading to the ping', 'Spotted someone', 'Let’s split up', 'Cover the exits', 'Regroup at the library'],
};

function renderSheet(v) {
  const sh = $('#sheet');
  if (!sh) return;
  const type = S.sheet?.type;
  if (!type) { sh.hidden = true; return; }
  sh.hidden = false;
  let body = '';
  const my = v.my;
  if (type === 'code') {
    body = `<h2>Your catch code</h2><p>Found? Show this to the seeker. They scan it or type the number.</p>
      <div class="code-show"><div class="qr" id="qr"></div><p class="digits">${esc(v.secret || '····')}</p></div>`;
  } else if (type === 'catch') {
    if (v.practice) {
      const near = v.alive.filter((p) => v.locs[p.uid] && gps.state.xy && dist(v.locs[p.uid].xy, gps.state.xy) < 15);
      body = `<h2>Tag a hider</h2><p>Bots can’t show a code, so in practice you tag anyone within 15 m.</p>
        ${near.length ? `<div class="pick">${near.map((p) => `<button class="btn primary" data-act="tag" data-uid="${p.uid}">Tag ${esc(p.name)}</button>`).join('')}</div>` : '<p class="empty">Nobody close enough. Walk towards a ping circle and look for a ringed dot.</p>'}`;
    } else {
      const sel = S.sheet.uid && v.alive.find((p) => p.uid === S.sheet.uid) ? S.sheet.uid : null;
      body = `<h2>Catch a hider</h2>
        <button class="btn primary big" data-act="scan">Scan their code</button>
        <p class="or">or pick who you found and type their code</p>
        <div class="pick">${v.alive.map((p) => `<button class="chip${sel === p.uid ? ' on' : ''}" data-act="pick" data-uid="${p.uid}" aria-pressed="${sel === p.uid}">${esc(p.name)}</button>`).join('') || '<p class="empty">No hiders left.</p>'}</div>
        <form class="codeform" id="codeform"><input id="cc" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" placeholder="4-digit code" autocomplete="off" aria-label="Catch code"><button class="btn primary"${sel ? '' : ' disabled'}>Catch</button></form>`;
    }
  } else if (type === 'scan') {
    body = '<h2>Scan their code</h2><div class="scanbox"><video id="scanv" muted playsinline></video><span class="scan-frame"></span></div><p class="hint" id="scanmsg">Point the camera at the code on their screen.</p>';
  } else if (type === 'chat') {
    const chans = [my.role === 'seeker' ? 's' : 'h'];
    if (v.settings.chat === 'all') chans.push('all');
    const ch = chans.includes(S.sheet.ch) ? S.sheet.ch : chans[0];
    S.sheet.ch = ch;
    const msgs = Object.values(v.chat[ch] || {}).sort((a, b) => a.t - b.t).slice(-60);
    const name = { h: 'Hiders', s: 'Seekers', all: 'Everyone' };
    body = `<h2>Chat</h2>
      ${chans.length > 1 ? `<div class="seg">${chans.map((c) => `<button data-act="chan" data-c="${c}" aria-pressed="${c === ch}">${name[c]}</button>`).join('')}</div>` : `<p class="hint">Only ${name[ch].toLowerCase()} see this.</p>`}
      <div class="msgs" id="msgs">${msgs.map((m) => `<p class="${m.uid === v.me ? 'mine' : ''}"><b>${esc(m.uid === v.me ? 'You' : m.name)}</b> ${esc(m.text)}</p>`).join('') || '<p class="empty">No messages yet.</p>'}</div>
      <div class="composer">
        <div class="quick" role="group" aria-label="Quick replies">${QUICK[my.role === 'seeker' ? 's' : 'h'].map((q) => `<button class="chip" data-act="say" data-t="${esc(q)}">${esc(q)}</button>`).join('')}</div>
        <form class="sayform" id="sayform"><input id="say" maxlength="140" placeholder="Type a message" autocomplete="off" enterkeyhint="send" aria-label="Message"><button class="btn primary">Send</button></form>
      </div>`;
    localStorage.setItem('snuhs-chatseen-' + v.code, String(v.now));
  } else if (type === 'players') {
    const status = (p) => {
      if (p.role === 'seeker') return p.caughtBy ? 'Seeker (was caught)' : 'Seeker';
      if (p.alive) return v.catches[p.uid] ? 'Caught' : 'Hiding';
      if (p.status === 'out') return 'Out of bounds';
      if (p.status === 'offradar') return 'Location went off';
      const by = v.list.find((x) => x.uid === p.caughtBy)?.name;
      return by ? `Caught by ${esc(by)}` : 'Caught';
    };
    const groups = [['Hiders', v.list.filter((p) => p.role === 'hider')], ['Seekers', v.seekers]];
    const nums = bibs(v);
    body = `<h2>Players</h2>${groups.map(([h, ps]) => `<h3>${h}</h3><ul class="plist">${ps.map((p) => `<li class="${p.role === 'hider' && !p.alive ? 'gone' : ''}">${bib(p, nums[p.uid])}<span class="pname">${esc(p.name)}${p.uid === v.me ? ' <em>you</em>' : ''}</span><span class="pstat">${status(p)}</span></li>`).join('')}</ul>`).join('')}
      <div class="sheet-actions">${v.isHost ? '<button class="btn" data-act="endnow">End game now</button>' : ''}<button class="btn text" data-act="leave">Leave game</button></div>`;
  }
  const html = `<div class="sheet-card" role="dialog" aria-modal="true" aria-labelledby="sheet-title"><button class="sheet-x" data-act="sheet-close" aria-label="Close">×</button>${body.replace('<h2>', '<h2 id="sheet-title">')}</div>`;
  const hadFocus = sh.contains(document.activeElement) ? document.activeElement.dataset.act + (document.activeElement.dataset.uid || document.activeElement.dataset.c || '') : null;
  const changed = setHTML(sh, 'sheet', html);
  if (!changed) return;
  // Keep keyboard focus inside the sheet: on first open go to its first control,
  // on a live update return to the same control.
  const again = hadFocus && [...sh.querySelectorAll('[data-act]')].find((b) => b.dataset.act + (b.dataset.uid || b.dataset.c || '') === hadFocus);
  if (again) again.focus();
  else if (!S.sheet.focused) { S.sheet.focused = true; (sh.querySelector('.sheet-card [data-act]:not(.sheet-x), .sheet-card input') || sh.querySelector('.sheet-x'))?.focus(); }
  if (type === 'code' && v.secret) {
    qrSvg(encodeCatch(v.code, v.me, v.secret)).then((svg) => { const q = $('#qr'); if (q) q.innerHTML = svg; }).catch(() => { const q = $('#qr'); if (q) q.remove(); });
  }
  if (type === 'catch') {
    $('#codeform')?.addEventListener('submit', (e) => {
      e.preventDefault();
      doCatch(S.sheet.uid, $('#cc').value);
    });
  }
  if (type === 'chat') {
    const box = $('#msgs');
    if (box) box.scrollTop = box.scrollHeight;
    $('#sayform')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const i = $('#say');
      S.session.sendChat(S.sheet.ch, i.value);
      i.value = '';
    });
  }
  if (type === 'scan' && !S.scanAbort) startScan();
}

async function startScan() {
  S.scanAbort = new AbortController();
  try {
    const hit = await scanInto($('#scanv'), S.scanAbort.signal);
    S.scanAbort = null;
    if (!hit) return;
    if (hit.game !== S.session.code) { toast('That code is from a different game.'); return openSheet('catch'); }
    await doCatch(hit.uid, hit.code);
  } catch (e) {
    S.scanAbort = null;
    const m = $('#scanmsg');
    if (m) m.textContent = /denied|NotAllowed/i.test(e.name + e.message) ? 'Camera access is blocked. Type their code instead.' : 'Can’t open the camera here. Type their code instead.';
  }
}

async function doCatch(uid, code) {
  const v = S.view;
  if (!uid) return toast('Pick who you found first.');
  if (!/^\d{4}$/.test(String(code || '').trim())) return toast('Codes are 4 digits.');
  const name = v.list.find((p) => p.uid === uid)?.name || 'them';
  try {
    await S.session.catchHider(uid, code);
    vibrate([60, 40, 160]);
    toast(`Caught ${name}.`, 'good');
    closeSheet();
  } catch (e) {
    toast(e.message === 'wrong-code' ? `That isn’t ${name}’s code. Check their screen and try again.` : 'Couldn’t record the catch. Try again.', 'bad');
  }
}

function openSheet(type, extra = {}) {
  S.scanAbort?.abort();
  S.scanAbort = null;
  if (!S.sheet) S.sheetOpener = document.activeElement;
  S.sheet = { type, ...extra };
  delete S.cache.sheet;
  if (S.view) renderSheet(S.view);
}
function closeSheet() {
  S.scanAbort?.abort();
  S.scanAbort = null;
  S.sheet = null;
  delete S.cache.sheet;
  const sh = $('#sheet');
  if (sh) { sh.hidden = true; sh.innerHTML = ''; }
  if (S.view && S.screen === 'game') renderGame(S.view);
  // Return focus to whatever opened the sheet (dock buttons are rebuilt, so match by action).
  const op = S.sheetOpener;
  S.sheetOpener = null;
  const target = op && (document.contains(op) ? op : document.querySelector(`[data-act="${op.dataset?.act}"][data-s="${op.dataset?.s}"]`));
  target?.focus?.();
}

// ─── End ───
function renderEnd(v) {
  if (S.screen === 'end' && S.cache.endKey === JSON.stringify([v.meta, v.list.length])) return;
  leaveMaps();
  S.screen = 'end';
  S.cache.endKey = JSON.stringify([v.meta, v.list.length]);
  gps.releaseAwake();
  if (v.isHost && !v.practice && localStorage.getItem('snuhs-ended-' + v.code) !== '1') {
    localStorage.setItem('snuhs-ended-' + v.code, '1');
    trackGameEnd(S.store, v.code, v);
  }
  const winner = v.meta.winner || (v.alive.length ? 'hiders' : 'seekers');
  const iWon = (winner === 'hiders' && v.my.role === 'hider' && v.my.alive) || (winner === 'seekers' && v.my.role === 'seeker');
  const length = (v.meta.endedAt || v.meta.endsAt) - v.meta.hideEndsAt;
  const survived = (p) => (p.alive ? 'Never found' : p.status === 'out' ? 'Left the area' : p.status === 'offradar' ? 'Location went off' : `Found after ${fmt((p.caughtAt || p.outAt || v.meta.endedAt) - v.meta.hideEndsAt)}`);
  const catches = {};
  for (const c of Object.values(v.catches)) catches[c.by] = (catches[c.by] || 0) + 1;
  const hiders = v.list.filter((p) => p.role === 'hider' || p.caughtBy);
  const nums = bibs(v);
  // Your card (Gold or Holo for winners), the story picture, and the distance board
  const rec = S.session?.route;
  rec?.flush();
  const info = cardInfo(v, { km: rec?.km || 0 });
  const meRow = v.list.find((p) => p.uid === v.me) || v.my;
  const mine = catches[v.me] || 0;
  const lost = info.result === 'lost';
  let lead;
  if (lost && info.hiderish) {
    const by = meRow.caughtBy ? v.list.find((p) => p.uid === meRow.caughtBy)?.name : null;
    const at = posAt(rec?.pts || [], meRow.caughtAt || meRow.outAt);
    const where = at ? ` ${nearestZone(at).inside ? 'at' : 'near'} ${nearestZone(at).zone.name}` : '';
    lead = meRow.status === 'out' ? `You stayed outside the play area too long, after ${fmt((meRow.outAt || v.meta.endedAt) - v.meta.hideEndsAt)}.`
      : meRow.status === 'offradar' ? 'Your location stopped updating for too long.'
      : `Caught${by ? ` by ${esc(by)}` : ''}${esc(where)} after ${fmt((meRow.caughtAt || v.meta.endedAt) - v.meta.hideEndsAt)}.`;
  } else if (lost) {
    lead = `${v.alive.length} ${v.alive.length === 1 ? 'hider' : 'hiders'} stayed hidden for ${fmt(length)}. You caught ${mine}.`;
  } else {
    lead = winner === 'hiders' ? `${v.alive.length} ${v.alive.length === 1 ? 'hider' : 'hiders'} stayed hidden for ${fmt(length)}.` : `Every hider was found in ${fmt(length)}.`;
  }
  const cap = info.result === 'won' ? `<p class="cover-cap win">You won · ${tierLabel(info)}</p>` : info.result === 'team' ? '<p class="cover-cap">Your team won</p>' : '<p class="cover-cap">Game over</p>';
  const h1 = lost ? (info.hiderish ? 'So close' : 'They got away') : winner === 'hiders' ? 'Hiders win' : 'Seekers win';
  const swatches = [...(info.tier === 'holo' ? [[HOLO, 'Holo']] : []), ...(info.tier !== 'normal' ? [[GOLD, 'Gold']] : []), ...ROUTE_COLORS];
  const color = tierColor(info) || routeColor();
  S.endRole = v.my.role === 'hider' || v.my.caughtBy ? 'hider' : 'seeker';
  app.innerHTML = `
  <main class="end ${info.result} tier-${info.tier}">
    <section class="end-head ${winner}">
      ${cap}
      <h1>${h1}</h1>
      <p>${lead}</p>
      <p class="closest" id="closest" hidden></p>
    </section>
    <section class="block card-block">
      <h2>${info.result === 'won' ? `Your ${tierLabel(info)}` : 'Your card'}</h2>
      ${info.result === 'won' ? `<p class="hint">${info.tier === 'holo' ? 'The rarest card in the game.' : 'Only winners get this card.'}</p>` : ''}
      <div class="card3d ${info.tier}" id="card3d"><canvas id="cardcv" width="860" height="1200" role="img" aria-label="${esc(tierLabel(info))}: ${esc(info.title.toLowerCase())}, ${kmText(rec?.km || 0)} km"></canvas><span class="card-sheen" aria-hidden="true"></span></div>
      <canvas id="story" width="1080" height="1920" hidden></canvas>
      <div class="swatches" role="radiogroup" aria-label="Route colour">${swatches.map(([c, n]) => `<button type="button" role="radio" aria-label="${n}" aria-checked="${c === color}" data-act="route-color" data-c="${c}" class="${c === HOLO ? 'sw-holo' : c === GOLD ? 'sw-gold' : ''}" style="--c:${c === HOLO ? '#c9a7ff' : c}"></button>`).join('')}</div>
      <button class="btn primary big" data-act="share-story">Add to Insta story</button>
    </section>
    <section class="block"><h2>Who walked the most</h2><ol class="plist kmlist" id="kmlist"></ol><button class="btn" id="allroutes" data-act="all-routes" hidden>See everyone’s routes</button></section>
    ${reviewCardHTML(v)}
    <section class="block"><h2>Hiders</h2><ul class="plist">${hiders.map((p) => `<li>${bib({ role: 'hider' }, nums[p.uid])}<span class="pname">${esc(p.name)}${p.uid === v.me ? ' <em>you</em>' : ''}</span><span class="pstat">${survived(p)}</span></li>`).join('')}</ul></section>
    <section class="block"><h2>Seekers</h2><ul class="plist">${v.list.filter((p) => p.role === 'seeker' && !p.caughtBy).map((p) => `<li>${bib(p, nums[p.uid])}<span class="pname">${esc(p.name)}${p.uid === v.me ? ' <em>you</em>' : ''}</span><span class="pstat">${catches[p.uid] || 0} caught</span></li>`).join('')}</ul></section>
    <div class="lobby-foot end-foot">${lost ? '<button class="btn primary big" data-act="play-again">Play again</button><button class="btn text" data-act="home">Back to start</button>' : '<button class="btn primary big" data-act="home">Back to start</button>'}</div>
  </main>`;
  bindReviewCard(v);
  setupCard(v, info, color);
  setupRoutes(v);
}

// ─── Review after a game ───
// Honest about who sees what: the wall shows no names, and only the creator can see who wrote each review.
const reviewGame = (v) => (v.practice ? 'practice' : v.code);

function reviewCardHTML(v) {
  if (!onlineReady()) return '';
  if (localStorage.getItem('snuhs-reviewed-' + reviewGame(v))) {
    return '<section class="block review" id="review"><h2>Thanks for your review</h2><p><a class="link" href="reviews.html">See the review wall</a></p></section>';
  }
  const d = S.revDraft?.game === reviewGame(v) ? S.revDraft : { stars: 0, text: '' };
  return `<section class="block review" id="review">
    <h2 id="rev-h">How was it?</h2>
    <form id="revf" class="revf" aria-labelledby="rev-h">
      <fieldset class="stars"><legend class="sr">Your rating</legend>
        ${[1, 2, 3, 4, 5].map((n) => `<input type="radio" name="stars" id="st${n}" value="${n}"${d.stars === n ? ' checked' : ''}><label for="st${n}"${n <= d.stars ? ' class="on"' : ''}><span aria-hidden="true">★</span><span class="sr">${n} ${n === 1 ? 'star' : 'stars'}</span></label>`).join('')}
      </fieldset>
      <label class="sr" for="revx">Your review</label>
      <textarea id="revx" maxlength="400" rows="3" placeholder="Be brutal. e.g. “what a rubbish game and waste of time”">${esc(d.text)}</textarea>
      <p class="hint">Your review goes on the review wall without your name. Only the creator can see who wrote it.</p>
      <button class="btn primary" id="revsend"${d.stars ? '' : ' disabled'}>Post review</button>
    </form>
  </section>`;
}

function bindReviewCard(v) {
  const f = $('#revf');
  if (!f) return;
  const game = reviewGame(v);
  const save = () => {
    const stars = +(f.querySelector('input[name=stars]:checked')?.value || 0);
    S.revDraft = { game, stars, text: $('#revx').value };
    f.querySelectorAll('.stars label').forEach((l, i) => l.classList.toggle('on', i < stars));
    $('#revsend').disabled = !stars;
  };
  f.addEventListener('change', save);
  f.addEventListener('input', save);
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    save();
    const { stars, text } = S.revDraft;
    if (!stars) return;
    const btn = $('#revsend');
    btn.disabled = true;
    btn.textContent = 'Posting…';
    const done = (title) => {
      localStorage.setItem('snuhs-reviewed-' + game, '1');
      S.revDraft = null;
      $('#review').innerHTML = `<h2>${title}</h2><p><a class="link" href="reviews.html">See the review wall</a></p>`;
      sessionStorage.removeItem('snuhs-wallsum');
    };
    let store = null;
    try {
      store = v.practice ? await getOnline() : S.store;
      if (!store || store.kind !== 'firebase') throw new Error('offline');
      const role = v.practice ? 'practice' : v.my.role === 'hider' || v.my.caughtBy ? 'hider' : 'seeker';
      await postReview(store, { game, stars, text, role, name: v.my.name || localStorage.getItem('snuhs-name') || 'Player' });
      done('Thanks. It’s on the wall.');
    } catch (err) {
      if (store && /permission/i.test(err.message) && await alreadyReviewed(store, game)) return done('You already reviewed this game');
      console.warn(err);
      toast('Couldn’t post your review. Check your connection and try again.', 'bad');
      btn.disabled = false;
      btn.textContent = 'Post review';
    }
  });
}

// ─── Your route after the game ───
const routeColor = () => localStorage.getItem('snuhs-route-color') || ROUTE_COLORS[0][0];

// Where I was at a given time (my route keeps a time with every point)
function posAt(raw, t) {
  if (!t || !raw?.length || raw[0].length < 3) return null;
  let best = raw[0];
  for (const p of raw) if (Math.abs(p[2] - t) < Math.abs(best[2] - t)) best = p;
  return Math.abs(best[2] - t) < 5 * 60000 ? [best[0], best[1]] : null;
}

// Red crosses on the card: where I caught someone (seekers), or where I got caught
function catchMarks(v, raw) {
  const ts = Object.values(v.catches || {}).filter((c) => c.by === v.me).map((c) => c.at);
  const me = v.list.find((p) => p.uid === v.me);
  if (me?.caughtAt) ts.push(me.caughtAt);
  return ts.map((t) => posAt(raw, t)).filter(Boolean);
}

// The nearest any seeker got to me at a ping (both positions are saved at every ping)
async function closestCall(v) {
  const [pings, ss] = await Promise.all([S.store.get(`games/${v.code}/pings`), S.store.get(`games/${v.code}/ss`)]);
  let best = null;
  for (const [k, entries] of Object.entries(pings || {})) {
    const m = entries?.[v.me];
    if (!m || m.lat == null) continue;
    const a = toXY(m.lat, m.lng);
    for (const [uid, sn] of Object.entries(ss?.[k] || {})) {
      if (uid === v.me || !sn || sn.lat == null) continue;
      const d = dist(a, toXY(sn.lat, sn.lng));
      if (!best || d < best.d) best = { d, k: +k, xy: a };
    }
  }
  return best;
}

// A winner's card number: "Survivor #27" is the 27th survivor card ever given out.
// Claimed once per game, so reopening the game shows the same number.
async function cardSerial(v, kind) {
  const key = 'snuhs-card-' + v.code;
  try { const c = JSON.parse(localStorage.getItem(key) || 'null'); if (c?.k === kind && c.n) return c.n; } catch { /* ignore */ }
  const path = `cards/c/${v.code}/${v.me}`;
  let claim = await S.store.get(path).catch(() => null);
  if (!claim) {
    const n = await S.store.next(`cards/n/${kind}`);
    claim = { k: kind, n, t: S.store.now() };
    try { await S.store.set(path, claim); } catch { claim = (await S.store.get(path).catch(() => null)) || claim; }
  }
  localStorage.setItem(key, JSON.stringify(claim));
  return claim.n;
}

function drawMyCard() {
  const c = S.endCard;
  if (!c) return;
  const opts = { pts: c.pts, color: c.color, marks: c.marks };
  const cv = $('#cardcv');
  if (cv) drawCard(cv, c.info, opts);
  const st = $('#story');
  if (st) drawCardStory(st, c.info, opts);
  const front = document.querySelector('.reveal .face.front');
  if (front) drawCard(front, c.info, opts);
}

function setupCard(v, info, color) {
  const rec = S.session?.route;
  const raw = rec?.pts || [];
  const km = rec?.km || 0;
  S.endCard = { code: v.code, info, pts: raw.map((p) => [p[0], p[1]]), km, color, marks: catchMarks(v, raw) };
  drawMyCard();
  cardFonts().then(drawMyCard);
  initTilt();
  const wantSerial = info.kind && !v.practice && S.store.kind === 'firebase';
  Promise.all([
    wantSerial ? cardSerial(v, info.kind).catch(() => null) : null,
    info.hiderish ? closestCall(v).catch(() => null) : null,
  ]).then(([serial, closest]) => {
    if (S.endCard?.code !== v.code) return;
    S.endCard.info = cardInfo(v, { km, serial, closest });
    drawMyCard();
    const el = $('#closest');
    if (el && closest) { el.hidden = false; el.innerHTML = `<b>Closest call:</b> a seeker was ${Math.max(1, Math.round(closest.d))} m from you at ping ${closest.k + 1}.`; }
    const sub = $('#revealsub');
    if (sub && serial) sub.textContent = `${S.endCard.info.foot.replace(/#/, 'card #')} · ${info.tier === 'holo' ? 'the rarest card in the game' : 'winners only'}`;
  });
  if (info.result === 'won' && !REDUCE && localStorage.getItem('snuhs-reveal-' + v.code) !== '1') {
    localStorage.setItem('snuhs-reveal-' + v.code, '1');
    revealCard();
  }
}

const REDUCE = matchMedia('(prefers-reduced-motion: reduce)').matches;

// Winners: the card rises face down, flips over, confetti
function revealCard() {
  const c = S.endCard;
  closeReveal();
  const el = document.createElement('div');
  el.className = `reveal ${c.info.tier}`;
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-label', `You won a ${tierLabel(c.info)}`);
  el.innerHTML = `<canvas class="confetti" aria-hidden="true"></canvas>
    <p class="reveal-cap">${c.info.tier === 'holo' ? 'Holo card unlocked' : 'Gold card unlocked'}</p>
    <div class="reveal-stage"><div class="flip"><canvas class="face back" width="860" height="1200"></canvas><canvas class="face front" width="860" height="1200"></canvas></div></div>
    <p class="reveal-sub" id="revealsub">${c.info.tier === 'holo' ? 'The rarest card in the game' : 'Only winners get this card'}</p>
    <div class="reveal-actions"><button class="btn primary big" data-act="share-story">Add to Insta story</button><button class="btn text" data-act="reveal-close">See the results</button></div>`;
  document.body.appendChild(el);
  drawCardBack(el.querySelector('.face.back').getContext('2d'), c.info);
  drawMyCard();
  setTimeout(() => { if (!el.isConnected) return; vibrate([40, 50, 140]); confetti(el.querySelector('.confetti'), c.info.tier); }, 1450);
  el.querySelector('[data-act=share-story]').focus({ preventScroll: true });
}
function closeReveal() { document.querySelector('.reveal')?.remove(); }

function confetti(cv, tier) {
  const dpr = Math.min(2, devicePixelRatio || 1);
  const W = innerWidth, H = innerHeight;
  cv.width = W * dpr; cv.height = H * dpr;
  const g = cv.getContext('2d');
  g.scale(dpr, dpr);
  const cols = tier === 'holo' ? ['#ff6ad5', '#c774e8', '#8bd3ff', '#94f7c5', '#fff59d', '#ffffff'] : ['#f6d77a', '#fff0b3', '#d9a43b', '#ffffff', '#ffcf5a'];
  const parts = Array.from({ length: 170 }, () => {
    const a = -Math.PI / 2 + (Math.random() - 0.5) * 2.4;
    const sp = 7 + Math.random() * 11;
    return { x: W / 2, y: H * 0.46, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, r: Math.random() * 6, vr: (Math.random() - 0.5) * 0.4, w: 6 + Math.random() * 6, h: 10 + Math.random() * 8, c: cols[Math.floor(Math.random() * cols.length)] };
  });
  const t0 = performance.now();
  const step = (t) => {
    const age = t - t0;
    g.clearRect(0, 0, W, H);
    for (const p of parts) {
      p.vx *= 0.985; p.vy = p.vy * 0.985 + 0.32; p.x += p.vx; p.y += p.vy; p.r += p.vr;
      g.save(); g.translate(p.x, p.y); g.rotate(p.r); g.globalAlpha = Math.max(0, 1 - age / 3200);
      g.fillStyle = p.c; g.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * Math.abs(Math.cos(p.r * 2))); g.restore();
    }
    if (age < 3300 && cv.isConnected) requestAnimationFrame(step); else g.clearRect(0, 0, W, H);
  };
  requestAnimationFrame(step);
}

// The card tilts with your finger (or the phone) and the light moves across it
function initTilt() {
  const box = $('#card3d');
  if (!box || REDUCE) return;
  let tx = 0, ty = 0, rx = 0, ry = 0, active = 0, ori = null;
  const move = (x, y) => { const r = box.getBoundingClientRect(); ty = ((x - r.left) / r.width - 0.5) * 22; tx = ((y - r.top) / r.height - 0.5) * -18; active = performance.now(); };
  box.addEventListener('pointermove', (e) => move(e.clientX, e.clientY));
  box.addEventListener('pointerdown', (e) => {
    move(e.clientX, e.clientY);
    // iPhones ask once before a page can read the tilt
    if (typeof DeviceOrientationEvent !== 'undefined' && DeviceOrientationEvent.requestPermission && !S.tiltAsked) {
      S.tiltAsked = true;
      DeviceOrientationEvent.requestPermission().catch(() => {});
    }
  });
  const onOri = (e) => {
    if (e.beta == null) return;
    if (!ori) ori = { b: e.beta, g: e.gamma };
    tx = Math.max(-14, Math.min(14, (e.beta - ori.b) * -0.6));
    ty = Math.max(-18, Math.min(18, (e.gamma - ori.g) * 0.8));
    active = performance.now();
  };
  addEventListener('deviceorientation', onOri);
  const loop = (t) => {
    if (!box.isConnected) { removeEventListener('deviceorientation', onOri); return; }
    if (t - active > 1800) { tx = Math.sin(t / 1300) * 5; ty = Math.sin(t / 900) * 9; }
    rx += (tx - rx) * 0.08; ry += (ty - ry) * 0.08;
    box.style.setProperty('--rx', rx.toFixed(2) + 'deg');
    box.style.setProperty('--ry', ry.toFixed(2) + 'deg');
    box.style.setProperty('--mx', (50 + ry * 2.6).toFixed(1) + '%');
    box.style.setProperty('--my', (50 - rx * 2.6).toFixed(1) + '%');
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}

function setupRoutes(v) {
  const rec = S.session?.route;
  rec?.flush();
  const pts = (rec?.pts || []).map((p) => [p[0], p[1]]);
  S.endRoute = { pts, km: rec?.km || 0 };
  // Upload my route once (a few KB), so everyone can compare distances and routes.
  const upKey = 'snuhs-route-up-' + v.code;
  if (pts.length >= 2 && !localStorage.getItem(upKey)) {
    S.store.set(`games/${v.code}/routes/${v.me}`, { km: +rec.km.toFixed(3), p: encodeRoute(rec.pts), t: v.now })
      .then(() => localStorage.setItem(upKey, '1')).catch(() => {});
  }
  S.routesOff?.();
  S.allRoutes = {};
  S.routesOff = S.store.on(`games/${v.code}/routes`, (val) => { S.allRoutes = val || {}; renderKmBoard(v); }, () => {});
  renderKmBoard(v);
}

function renderKmBoard(v) {
  const box = $('#kmlist');
  if (!box) return;
  const all = { ...(S.allRoutes || {}) };
  if ((S.endRoute?.pts.length || 0) >= 2 && !all[v.me]) all[v.me] = { km: S.endRoute.km };
  const rows = Object.entries(all)
    .map(([uid, r]) => ({ uid, km: +r.km || 0, name: v.list.find((p) => p.uid === uid)?.name || 'Player' }))
    .sort((a, b) => b.km - a.km);
  box.innerHTML = rows.length
    ? rows.map((r, i) => `<li${r.uid === v.me ? ' class="me"' : ''}><span class="rank">${i === 0 && r.km > 0 ? '🏃' : i + 1}</span><span class="pname">${esc(r.name)}${r.uid === v.me ? ' <em>you</em>' : ''}</span><span class="pstat">${kmText(r.km)} km</span></li>`).join('')
    : '<li class="hint">Distances show up here as players finish.</li>';
  const btn = $('#allroutes');
  if (btn) btn.hidden = !Object.values(all).some((r) => r.p);
}

function openAllRoutes() {
  const v = S.view;
  if (!v) return;
  closeAllRoutes();
  const palette = ['#3d9bff', '#ff4fd8', '#38f28a', '#ffb020', '#ff3b5c', '#b18cff', '#2ee6d6', '#ff7a45', '#f5f56b', '#ffffff'];
  const list = Object.entries(S.allRoutes || {}).filter(([, r]) => r.p).map(([uid, r], i) => ({
    pts: decodeRoute(r.p),
    color: uid === v.me ? routeColor() : palette[i % palette.length],
    label: `${v.list.find((p) => p.uid === uid)?.name || 'Player'} · ${kmText(+r.km || 0)} km`,
  }));
  const wrap = document.createElement('div');
  wrap.className = 'routes-view';
  wrap.setAttribute('role', 'dialog');
  wrap.setAttribute('aria-label', 'Everyone’s routes');
  wrap.innerHTML = '<header class="drawer-head"><h2>Everyone’s routes</h2><button class="btn text" data-act="routes-close">Close</button></header><div class="routes-map" id="routesmap"></div>';
  document.body.appendChild(wrap);
  S.routesMap = new CampusMap(wrap.querySelector('#routesmap'));
  S.routesMap.gLabels.style.display = 'none';
  S.routesMap.setRoutes(list);
  const all = list.flatMap((r) => r.pts);
  if (all.length > 1) S.routesMap.fit(all, 48);
}

function closeAllRoutes() {
  S.routesMap?.destroy();
  S.routesMap = null;
  document.querySelector('.routes-view')?.remove();
}

function leaveMaps() {
  S.map?.destroy();
  S.map = null;
  S.miniMap?.destroy();
  S.miniMap = null;
  S.sheet = null;
}

// ─── Events from the session ───
function onGameEvent(type, d) {
  const v = S.view;
  if (type === 'ping' && v && v.phase === 'seeking' && d.k > 0) {
    // Only flash pings that just happened (not old ones when you reopen the game).
    const at = v.meta.hideEndsAt + d.k * v.settings.pingMin * 60000;
    if (v.now - at > 6000) return;
    vibrate([80, 60, 80]);
    if (v.my?.role === 'hider' && v.my.alive) flash(`Ping ${d.k + 1}`, 'Everyone can see your exact spot. Move!', 'hider');
    else if (v.my?.role === 'seeker' || (v.my && !v.my.alive)) {
      const n = v.list.filter((p) => p.role === 'hider' && p.alive).length;
      pill(`Ping ${d.k + 1}`, `${n} ${n === 1 ? 'hider' : 'hiders'} on the map`);
    }
  } else if (type === 'siren' && v?.my?.alive) {
    // When a seeker is close the siren just stays quiet, with no message, so nothing about seekers leaks.
    if (!d.silent) {
      siren(1);
      vibrate([600]);
      toast('Your siren just went off. Anyone nearby heard it.');
    }
  } else if (type === 'hear') {
    siren(Math.max(0.12, Math.min(0.6, 1 - d.d / 100)));
    const dirs = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
    const bearing = (Math.atan2(d.dx, -d.dy) * 180 / Math.PI + 360) % 360;
    toast(`You hear a siren about ${Math.round(d.d / 10) * 10} m to the ${dirs[Math.round(bearing / 45) % 8]}.`);
  } else if (type === 'oob') vibrate([300, 100, 300]);
  else if (type === 'hunters' && S.map && S.session?.my?.role !== 'seeker') {
    // Seekers glow red on the hider's map for 2 seconds.
    S.map.flashHunters(d.list.map((h) => ({ xy: h.xy, label: h.name })), 2000);
    vibrate([40, 30, 40]);
  } else if (type === 'zone' && v && v.phase === 'seeking') {
    vibrate([200, 100, 200, 100, 200]);
    flash('Zone closing in', `Get inside the blue circle: ${Math.round(d.r)} m`, 'seeker');
  }
  else if (type === 'caught') vibrate([200, 80, 200, 80, 400]);
  else if (type === 'radio') {
    // Use the live session (not the last drawn view, which can lag in a background tab).
    if (S.session?.my?.role === 'seeker') { radioQ.push(d); playRadio(); }
  } else if (type === 'chat') {
    vibrate(40);
    if (S.sheet?.type !== 'chat') toast(`${d.name}: ${d.text}`);
  }
}

// ─── Actions ───
const ACTS = {
  create: () => createGame(),
  'practice-open': () => practiceSheet(),
  practice: (b) => startPractice(b.dataset.role),
  'modal-close': () => closeModal(),
  leave: () => {
    const v = S.view;
    if (v && v.phase !== 'lobby' && v.phase !== 'ended' && !v.practice && !confirm('Leave this game? You can rejoin with the code while it’s running.')) return;
    leaveGame();
  },
  home: () => { localStorage.removeItem('snuhs-current'); gps.stop(); renderHome(); },
  share: async () => {
    const url = `${location.origin}${location.pathname}?join=${S.session.code}`;
    const text = `Join my hide and seek game on campus. Code ${S.session.code}`;
    trackShare(S.session.store);
    try {
      if (navigator.share) await navigator.share({ title: 'SNU Hide & Seek', text, url });
      else { await navigator.clipboard.writeText(url); toast('Invite link copied.'); }
    } catch { /* cancelled */ }
  },
  gps: () => gps.start(),
  'loc-help': () => locHelp(),
  'route-color': (b) => {
    const c = b.dataset.c;
    // Gold and Holo are only for winners' cards, so they aren't kept as your usual colour.
    if (c !== GOLD && c !== HOLO) localStorage.setItem('snuhs-route-color', c);
    if (S.endCard) S.endCard.color = c;
    document.querySelectorAll('[data-act=route-color]').forEach((x) => x.setAttribute('aria-checked', String(x === b)));
    drawMyCard();
  },
  'reveal-close': () => closeReveal(),
  'play-again': () => (S.view?.practice ? startPractice(S.endRole || 'seeker') : ACTS.home()),
  'share-story': async () => {
    const cv = $('#story');
    if (!cv) return;
    const r = await shareImage(cv);
    if (r.ok) return;
    // This browser can't share pictures: show it so they can save it and post it from the gallery.
    const url = URL.createObjectURL(r.blob);
    openModal(`<h2>Save it, then post it</h2>
      <img class="story-full" src="${url}" alt="Your route this game">
      <p>${IN_APP ? 'Press and hold the picture and choose <b>Save</b>. Then add it to your Instagram story from your gallery.' : 'Download it, then add it to your Instagram story from your gallery.'}</p>
      <div class="choice"><a class="btn primary" href="${url}" download="snu-hide-and-seek-route.png">Download</a><button class="btn ghost" data-act="modal-close">Close</button></div>`);
  },
  'all-routes': () => openAllRoutes(),
  'routes-close': () => closeAllRoutes(),
  'home-mode': (b) => setHomeMode(b.dataset.v),
  'gps-retry': () => { closeModal(); gps.retry(); toast(gps.state.status === 'unavailable' ? 'This browser can’t share location.' : 'Asking for your location…'); },
  testloc: () => {
    const on = !gps.state.sim;
    // Only for this game: the next game starts on real GPS again.
    localStorage.setItem('snuhs-testloc', on ? S.view?.code || '' : '');
    if (on) gps.simulate(gps.state.xy || START_XY); else gps.useReal();
    S.session?._render();
  },
  set: (b) => {
    const s = S.session;
    const k = b.dataset.k;
    let val = b.dataset.v;
    if (val === 'true' || val === 'false') val = val === 'true';
    else if (/^\d+$/.test(val)) val = +val;
    if (k === 'area' && val === 'shape') return openDrawEditor();
    if (k === 'area') {
      const cur = S.view.settings.area || {};
      const c = gps.state.xy && isInside(gps.state.xy, CAMPUS.boundary) ? toLL(gps.state.xy) : toLL(START_XY);
      val = val === 'circle' ? { type: 'circle', lat: cur.lat ?? +c.lat.toFixed(6), lng: cur.lng ?? +c.lng.toFixed(6), r: cur.r || 500 } : { type: 'campus' };
    }
    s.store.set(`${s.base}/settings/${k}`, val);
  },
  step: (b) => {
    const s = S.session;
    const u = SETTINGS_UI.find((x) => x.k === b.dataset.k);
    const val = Math.max(u.min, Math.min(u.max, S.view.settings[u.k] + +b.dataset.d));
    s.store.set(`${s.base}/settings/${u.k}`, val);
  },
  role: (b) => S.session.store.set(`${S.session.base}/players/${b.dataset.uid}/role`, b.dataset.role),
  kick: (b) => {
    const p = S.view.list.find((x) => x.uid === b.dataset.uid);
    if (confirm(`Remove ${p?.name || 'this player'} from the game?`)) S.session.store.remove(`${S.session.base}/players/${b.dataset.uid}`);
  },
  'shuf-n': (b) => {
    S.shufN = Math.max(1, Math.min(S.view.list.length - 1, (S.shufN || 1) + +b.dataset.d));
    delete S.cache.shuffle;
    renderLobby(S.view);
  },
  shuffle: () => {
    const ids = S.view.list.map((p) => p.uid).sort(() => Math.random() - 0.5);
    const n = S.shufN || 1;
    const upd = {};
    ids.forEach((id, i) => { upd[`players/${id}/role`] = i < n ? 'seeker' : 'hider'; });
    S.session.store.update(S.session.base, upd);
  },
  'cancel-start': () => {
    const s = S.session;
    const v = S.view;
    if (!s || !v || !v.isHost || v.phase !== 'hiding') return;
    if (!confirm('Cancel the start? Everyone goes back to the lobby and you can start again.')) return;
    s.store.update(`${s.base}/meta`, { startAt: null, hideEndsAt: null, endsAt: null });
    trackGameCancel(s.store, s.code, v.meta?.startAt);
  },
  start: () => {
    const s = S.session;
    const v = S.view;
    const now = s.now();
    const hideEndsAt = now + v.settings.hideMin * 60000;
    s.store.update(`${s.base}/meta`, { startAt: now, hideEndsAt, endsAt: hideEndsAt + v.settings.gameMin * 60000 });
    trackGameStart(s.store, s.code, v);
  },
  sheet: (b) => openSheet(b.dataset.s),
  'sheet-close': () => closeSheet(),
  pick: (b) => { S.sheet.uid = b.dataset.uid; delete S.cache.sheet; renderSheet(S.view); setTimeout(() => $('#cc')?.focus(), 30); },
  scan: () => openSheet('scan'),
  tag: async (b) => {
    const name = S.view.list.find((p) => p.uid === b.dataset.uid)?.name;
    try { await S.session.practiceTag(b.dataset.uid); vibrate([60, 40, 160]); toast(`Tagged ${name}.`, 'good'); closeSheet(); } catch { toast('Already caught.'); }
  },
  chan: (b) => { S.sheet.ch = b.dataset.c; delete S.cache.sheet; renderSheet(S.view); },
  say: (b) => S.session.sendChat(S.sheet.ch, b.dataset.t),
  goto: (b) => S.map.centerOn([+b.dataset.x, +b.dataset.y], Math.max(S.map.v.s, 2.2)),
  locate: () => { if (gps.state.xy) S.map.centerOn(gps.state.xy, Math.max(S.map.v.s, 1.6)); else toast('No location yet.'); },
  'test-siren': () => { unlockAudio(); setTimeout(() => siren(1), 60); },
  // Keyboard and screen readers: press once to talk, press again to send.
  // (Touch and mouse use press-and-hold, handled with pointer events below.)
  'talk-key': (b, e) => {
    if (e.detail !== 0) return;
    if (S.talk === 'live') talkFinish();
    else if (!S.talk) talkPress(true);
  },
  'radio-replay': () => { if (S.radioLast) { radioQ.push(S.radioLast); playRadio(); } },
  theme: () => {
    localStorage.setItem('snuhs-theme', themeNow() === 'night' ? 'day' : 'night');
    applyTheme();
  },
  'draw-open': () => openDrawEditor(),
  'more-rules': () => { S.moreRules = !S.moreRules; if (S.view) renderLobby(S.view); },
  'draw-cancel': () => closeDrawEditor(),
  'draw-save': () => {
    const ring = S.drawRing;
    if (!ring || !S.session) return;
    const pts = [];
    for (const xy of ring) { const ll = toLL(xy); pts.push(+ll.lat.toFixed(6), +ll.lng.toFixed(6)); }
    S.session.store.set(`${S.session.base}/settings/area`, { type: 'shape', pts });
    closeDrawEditor();
    toast('Play area saved.', 'good');
  },
  dismiss: (b) => { S.dismissed[b.dataset.k] = true; delete S.cache.cover; renderGame(S.view); },
  endnow: () => {
    if (!confirm('End the game for everyone now?')) return;
    const v = S.view;
    S.session.store.update(`${S.session.base}/meta`, { endedAt: S.session.now(), winner: v.alive.length ? 'hiders' : 'seekers' });
  },
};

document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]');
  if (!b || b.disabled) return;
  const fn = ACTS[b.dataset.act];
  if (fn) { e.preventDefault(); fn(b, e); }
});
// Walkie-talkie: press and hold.
document.addEventListener('pointerdown', (e) => {
  if (e.button > 0 || !e.target.closest('[data-ptt]')) return;
  e.preventDefault();
  talkPress(false);
});
['pointerup', 'pointercancel'].forEach((t) => document.addEventListener(t, () => talkRelease()));
document.addEventListener('contextmenu', (e) => { if (e.target.closest('[data-ptt]')) e.preventDefault(); });
// Browsers allow sound only after a tap, so unlock audio on the first one.
document.addEventListener('pointerdown', () => { if (!audioReady()) unlockAudio(); }, true);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { if (document.querySelector('.drawer')) closeDrawEditor(); else if (document.querySelector('.modal')) closeModal(); else if (document.querySelector('.reveal')) closeReveal(); else if (S.sheet) closeSheet(); }
});

// Rerender the lobby/game when GPS changes (status line, my marker).
gps.onChange(() => { if (S.session && S.view) S.session._render(); });

// Session needs a phase helper for leave.
Session.prototype.phaseNow = function phaseNow() {
  const v = this.view();
  return v.phase;
};

// ─── Boot ───
(async function boot() {
  const params = new URLSearchParams(location.search);
  renderHome({ joinCode: params.get('join') || '' });
  // Count the visit for the owner's stats page (anonymous, best-effort).
  if (onlineReady() && AUTH_MODE === 'anonymous') {
    const via = params.get('join') ? 'invite' : 'direct';
    (async () => {
      try {
        if (!S.online) { const st = new FirebaseStore(); await st.init(); S.online = st; }
        trackVisit(S.online, via);
      } catch { /* offline: skip */ }
    })();
  }
  const saved = JSON.parse(localStorage.getItem('snuhs-current') || 'null');
  if (saved && !params.get('join')) {
    try { await resume(saved); } catch (e) { console.warn(e); localStorage.removeItem('snuhs-current'); }
  }
})();
