// Game rules and the live session that ties the store, GPS and rules together.
// No server needed: every phone runs the same clock (synced to Firebase server
// time), the host's phone does the referee jobs, and the security rules stop
// seekers from reading hiders' live positions. Pings reveal exact spots.
import { playArea, zoneKey, inPlay, CAMPUS_CENTER, shrinkMinOf } from './campus.js';
import { toXY, toLL, dist } from './geo.js';
import { gps } from './gps.js';
import { RouteRecorder } from './route.js';

// Default play area: a 500 m circle around the middle of campus (ShadowHunt's default size).
const C = toLL(CAMPUS_CENTER);
export const DEFAULTS = {
  area: { type: 'circle', lat: +C.lat.toFixed(6), lng: +C.lng.toFixed(6), r: 500 },
  hideMin: 1,
  gameMin: 120,
  pingMin: 2,
  detail: 'fine',
  shrinkMin: 10,
  grace: 30,
  offRadarMin: 3,
  teamVisible: true,
  chat: 'team',
  mode: 'classic',
  testGps: false,
  siren: true,
  walkie: true,
  hunterFlash: true,
  heading: true,
};

// A hider's siren stays silent if a seeker is this close at the ping.
export const SIREN_QUIET_M = 20;

const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const newCode = () => Array.from({ length: 5 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('');
export const newSecret = () => String(Math.floor(Math.random() * 10000)).padStart(4, '0');

export function phaseOf(meta, now) {
  if (!meta || !meta.startAt) return 'lobby';
  if (meta.endedAt) return 'ended';
  if (now < meta.hideEndsAt) return 'hiding';
  if (now < meta.endsAt) return 'seeking';
  return 'ended';
}

export function pingIndex(meta, settings, now) {
  if (!meta?.hideEndsAt || now < meta.hideEndsAt) return -1;
  const t = Math.min(now, meta.endsAt - 1);
  return Math.floor((t - meta.hideEndsAt) / (settings.pingMin * 60000));
}

export function nextPingAt(meta, settings, now) {
  if (!meta?.hideEndsAt) return null;
  if (now < meta.hideEndsAt) return meta.hideEndsAt;
  const t = meta.hideEndsAt + (pingIndex(meta, settings, now) + 1) * settings.pingMin * 60000;
  return t < meta.endsAt ? t : null;
}

export const isAlive = (p, uid, catches) => !!p && p.role === 'hider' && p.status === 'in' && !(catches && catches[uid]);

export class Session {
  constructor(store, code, opts = {}) {
    this.store = store;
    this.code = code;
    this.me = store.uid;
    this.practice = !!opts.practice;
    this.base = `games/${code}`;
    this.route = new RouteRecorder(code); // my route this game, kept on this phone
    this.s = { meta: null, settings: null, players: null, catches: null, secret: null, pings: {}, locs: {}, chat: {}, hd: {}, loaded: {} };
    this.subs = [];
    this.locSubs = new Map();
    this.pingSubs = new Map();
    this.chatSubs = new Map();
    this.radioSub = null;
    this.radioSeen = new Set();
    this.listeners = new Set();
    this.events = new Set();
    this.lastPub = 0;
    this.lastPubXY = null;
    this.reportedK = -1;
    this.snapK = -1;
    this.sirenK = -1;
    this.flashK = -1;
    this.track = []; // my recent positions, for working out which way I'm heading
    this.lastHd = null;
    this.hdSub = null;
    this.seenPingK = -1;
    this.outSince = null;
    this.processedCatch = false;
    this.bots = null;
  }

  onChange(cb) { this.listeners.add(cb); return () => this.listeners.delete(cb); }
  onEvent(cb) { this.events.add(cb); return () => this.events.delete(cb); }
  _event(type, data) { this.events.forEach((cb) => cb(type, data)); }

  start() {
    const sub = (key, path) => this.subs.push(this.store.on(path, (v) => {
      this.s[key] = v;
      this.s.loaded[key] = true;
      if (key === 'players' || key === 'settings') this._syncSubs();
      this._render();
    }));
    sub('meta', `${this.base}/meta`);
    sub('settings', `${this.base}/settings`);
    sub('players', `${this.base}/players`);
    sub('catches', `${this.base}/catches`);
    sub('secret', `${this.base}/secrets/${this.me}`);
    this.timer = setInterval(() => this.tick(), 1000);
    this.unGps = gps.onChange(() => this._maybePublish());
    this.tick();
  }

  stop() {
    clearInterval(this.timer);
    this.subs.forEach((u) => u());
    [this.locSubs, this.pingSubs, this.chatSubs].forEach((m) => { m.forEach((u) => u()); m.clear(); });
    this.radioSub?.();
    this.radioSub = null;
    this.hdSub?.();
    this.hdSub = null;
    this.unGps?.();
    this.bots?.stop();
    this.listeners.clear();
    this.events.clear();
  }

  get my() { return this.s.players?.[this.me] || null; }
  get isHost() { return this.s.meta?.host === this.me; }
  now() { return this.store.now(); }

  // Subscribe to exactly the locations this player is allowed to see.
  _syncSubs() {
    const players = this.s.players || {};
    const settings = this.s.settings || DEFAULTS;
    const my = this.my;
    const want = new Set();
    for (const [uid, p] of Object.entries(players)) {
      if (uid === this.me) continue;
      if (this.practice) { want.add(uid); continue; }
      if (!my) continue;
      if (my.role === 'seeker' && p.role === 'seeker') want.add(uid);
      if (my.role === 'hider' && p.role === 'hider' && settings.teamVisible && my.status === 'in') want.add(uid);
    }
    for (const [uid, un] of this.locSubs) if (!want.has(uid)) { un(); this.locSubs.delete(uid); delete this.s.locs[uid]; }
    for (const uid of want) {
      if (this.locSubs.has(uid)) continue;
      this.locSubs.set(uid, this.store.on(`${this.base}/locs/${uid}`, (v) => {
        if (v) this.s.locs[uid] = v; else delete this.s.locs[uid];
        this._render();
      }, () => { this.locSubs.delete(uid); delete this.s.locs[uid]; }));
    }
    // Chat channels
    const chans = new Set();
    if (my && settings.chat !== 'off') chans.add(my.role === 'seeker' ? 's' : 'h');
    if (my && settings.chat === 'all') chans.add('all');
    for (const [c, un] of this.chatSubs) if (!chans.has(c)) { un(); this.chatSubs.delete(c); }
    for (const c of chans) {
      if (this.chatSubs.has(c)) continue;
      let first = true;
      this.chatSubs.set(c, this.store.on(`${this.base}/chat/${c}`, (v) => {
        const prev = this.s.chat[c] || {};
        this.s.chat[c] = v || {};
        if (!first) {
          for (const [k, m] of Object.entries(v || {})) if (!prev[k] && m.uid !== this.me) this._event('chat', { ...m, channel: c });
        }
        first = false;
        this._render();
      }));
    }
    // Hiders' directions: seekers only (the rules refuse everyone else).
    const hdOn = !!my && my.role === 'seeker' && settings.heading !== false;
    if (hdOn && !this.hdSub) {
      this.hdSub = this.store.on(`${this.base}/hd`, (v) => { this.s.hd = v || {}; this._render(); }, () => { this.hdSub = null; });
    } else if (!hdOn && this.hdSub) {
      this.hdSub();
      this.hdSub = null;
      this.s.hd = {};
    }
    // Walkie-talkie: seekers only. The rules refuse hiders, so this is never sent to them.
    const radioOn = !!my && my.role === 'seeker' && settings.walkie !== false;
    if (radioOn && !this.radioSub) {
      let first = true;
      this.radioSub = this.store.on(`${this.base}/radio`, (v) => {
        for (const [id, c] of Object.entries(v || {})) {
          if (this.radioSeen.has(id)) continue;
          this.radioSeen.add(id);
          // Skip clips that were already there when I tuned in, my own, and stale ones.
          if (first || !c || c.uid === this.me || this.now() - c.t > 45000) continue;
          this._event('radio', { id, uid: c.uid, name: c.name, d: c.d, ms: c.ms });
        }
        first = false;
      }, () => { this.radioSub = null; });
    } else if (!radioOn && this.radioSub) {
      this.radioSub();
      this.radioSub = null;
    }
  }

  _syncPingSubs(k) {
    const want = new Set([k, k - 1].filter((x) => x >= 0));
    for (const [kk, un] of this.pingSubs) if (!want.has(kk)) { un(); this.pingSubs.delete(kk); delete this.s.pings[kk]; }
    for (const kk of want) {
      if (this.pingSubs.has(kk)) continue;
      this.pingSubs.set(kk, this.store.on(`${this.base}/pings/${kk}`, (v) => {
        this.s.pings[kk] = v || {};
        this._render();
      }));
    }
  }

  _maybePublish(force) {
    const st = gps.state;
    if (!st.xy || !this.my) return;
    // Never share a rough "approximate" fix: it can put someone hundreds of metres off, even off campus.
    if (!gps.precise()) return;
    const now = this.now();
    const moved = this.lastPubXY ? dist(st.xy, this.lastPubXY) : Infinity;
    if (!force && now - this.lastPub < 4000 && moved < 6) return;
    if (!force && now - this.lastPub < 1500) return;
    this.lastPub = now;
    this.lastPubXY = st.xy;
    const ll = toLL(st.xy);
    this.store.set(`${this.base}/locs/${this.me}`, { lat: +ll.lat.toFixed(6), lng: +ll.lng.toFixed(6), acc: Math.round(st.acc || 0), t: now });
    this.store.update(`${this.base}/players/${this.me}`, { seen: now });
  }

  tick() {
    const { meta, settings, players, catches } = this.s;
    const now = this.now();
    if (!meta || !settings || !players) return this._render();
    const phase = phaseOf(meta, now);
    const my = this.my;
    this._maybePublish();
    // Record my route while I'm in play (precise GPS only, so the distance stays honest).
    if (my && (phase === 'hiding' || phase === 'seeking') && gps.precise()) {
      const active = my.role === 'seeker' ? my.status === 'in' : isAlive(my, this.me, catches);
      if (active) this.route.add(gps.state.xy, gps.state.acc, now);
    }

    if (phase === 'hiding' || phase === 'seeking') {
      const k = pingIndex(meta, settings, now);
      this._syncPingSubs(Math.max(k, 0));
      if (k > this.seenPingK && k >= 0) {
        this.seenPingK = k;
        this._event('ping', { k });
      }
      // Wait up to 15 s for a precise fix before reporting at a ping, then report the best we have.
      const pingAt = meta.hideEndsAt + Math.max(k, 0) * settings.pingMin * 60000;
      const fixOk = gps.state.xy && (gps.precise() || now - pingAt > 15000);
      // Hiders: report my exact spot for this ping (everyone in the game sees it).
      if (my && k >= 0 && k > this.reportedK && phase === 'seeking' && fixOk) {
        if (isAlive(my, this.me, catches)) {
          const ll = toLL(gps.state.xy);
          const z = zoneKey(gps.state.xy, 'fine');
          this.store.set(`${this.base}/pings/${k}/${this.me}`, { lat: +ll.lat.toFixed(6), lng: +ll.lng.toFixed(6), acc: Math.round(gps.state.acc || 0), z, r: 'h', t: now }).catch(() => {});
          this.reportedK = k;
        }
      }
      // Seekers leave a position snapshot at each ping, used only for the siren check.
      if (my && k >= 0 && k > this.snapK && phase === 'seeking' && my.role === 'seeker' && my.status === 'in' && fixOk) {
        const ll = toLL(gps.state.xy);
        this.store.set(`${this.base}/ss/${k}/${this.me}`, { lat: +ll.lat.toFixed(5), lng: +ll.lng.toFixed(5), t: now }).catch(() => {});
        this.snapK = k;
      }
      // Hiders: siren at each ping, unless a seeker is right next to them.
      if (my && k >= 0 && k > this.sirenK && phase === 'seeking' && settings.siren && isAlive(my, this.me, catches)) {
        this.sirenK = k;
        setTimeout(() => this._sirenCheck(k), 2000);
      }
      // Hiders: at each ping, see where the seekers are for 2 seconds.
      if (my && k >= 0 && k > this.flashK && phase === 'seeking' && my.role !== 'seeker' && settings.hunterFlash !== false) {
        this.flashK = k;
        setTimeout(() => this._huntersFlash(k), 1800);
      }
      // Hiders: share which way I'm moving (only the direction, never the position).
      if (my && phase === 'seeking' && my.role === 'hider' && settings.heading !== false && isAlive(my, this.me, catches) && gps.precise()) {
        this._shareHeading(now);
      }
      // The zone just started closing in: tell the screen.
      if (phase === 'seeking') {
        const z = playArea(settings, meta, now).zone;
        if (z && z.closing && z.step > (this.zoneStep ?? 0)) {
          this.zoneStep = z.step;
          if (now - (meta.hideEndsAt + z.step * shrinkMinOf(settings) * 60000) < 10000) this._event('zone', { r: z.target });
        }
      }
      // Out-of-bounds check (only counts once seeking starts). Never on a rough fix:
      // the clock holds until the phone has a precise position again.
      if (my && isAlive(my, this.me, catches) && gps.state.xy && !gps.precise()) {
        // hold: neither count nor reset
      } else if (my && isAlive(my, this.me, catches) && gps.state.xy) {
        const area = playArea(settings, meta, now);
        const inside = inPlay(gps.state.xy, area);
        if (inside) this.outSince = null;
        else if (phase === 'seeking') {
          if (!this.outSince) { this.outSince = now; this._event('oob', {}); }
          if (now - this.outSince > settings.grace * 1000) {
            this.store.update(`${this.base}/players/${this.me}`, { status: 'out', outAt: now });
            this._event('eliminated', { reason: 'out' });
          }
        }
      } else this.outSince = null;
    }

    // I got caught.
    if (my && my.role === 'hider' && my.status === 'in' && catches?.[this.me] && !this.processedCatch) {
      this.processedCatch = true;
      const c = catches[this.me];
      this._applyCatch(this.me, c);
      this._event('caught', { by: c.by });
    }

    if (this.isHost) this._referee(phase, now);
    this.bots?.tick(now, phase);
    this._render();
  }

  async _huntersFlash(k) {
    let snaps = null;
    try { snaps = await this.store.get(`${this.base}/ss/${k}`); } catch { return; }
    const list = [];
    for (const [uid, sp] of Object.entries(snaps || {})) {
      const p = this.s.players?.[uid];
      if (!p || p.role !== 'seeker' || p.status !== 'in') continue;
      list.push({ uid, name: p.name, xy: toXY(sp.lat, sp.lng) });
    }
    if (list.length) this._event('hunters', { k, list });
  }

  // Direction from my last ~10 seconds of movement. Standing still = not moving.
  _shareHeading(now) {
    const xy = gps.state.xy;
    this.track.push({ xy, t: now });
    while (this.track.length && now - this.track[0].t > 15000) this.track.shift();
    const old = this.track.find((p) => now - p.t <= 12000) || this.track[0];
    const dx = xy[0] - old.xy[0];
    const dy = xy[1] - old.xy[1];
    const moving = now - old.t >= 4000 && Math.hypot(dx, dy) >= 8;
    const b = moving ? Math.round(((Math.atan2(dx, -dy) * 180) / Math.PI + 360) % 360) : null;
    const last = this.lastHd;
    if (last && now - last.t < 3000) return;
    const turned = last && moving && last.m && Math.abs((((b - last.b) % 360) + 540) % 360 - 180) > 25;
    if (last && last.m === moving && !turned && now - last.t < 20000) return;
    this.lastHd = { b: b ?? last?.b ?? 0, m: moving, t: now };
    this.store.set(`${this.base}/hd/${this.me}`, this.lastHd).catch(() => {});
  }

  async _sirenCheck(k) {
    const my = this.my;
    if (!my || !isAlive(my, this.me, this.s.catches)) return;
    let snaps = null;
    try { snaps = await this.store.get(`${this.base}/ss/${k}`); } catch { /* no snapshots: play */ }
    let nearest = Infinity;
    const here = gps.state.xy;
    if (here && snaps) {
      for (const [uid, sp] of Object.entries(snaps)) {
        const p = this.s.players?.[uid];
        if (!p || p.role !== 'seeker' || p.status !== 'in') continue;
        nearest = Math.min(nearest, dist(here, toXY(sp.lat, sp.lng)));
      }
    }
    this._event('siren', { k, silent: nearest < SIREN_QUIET_M });
  }

  _applyCatch(uid, c) {
    const settings = this.s.settings;
    const upd = { caughtBy: c.by, caughtAt: c.at };
    if (settings.mode === 'infection') upd.role = 'seeker';
    else upd.status = 'caught';
    return this.store.update(`${this.base}/players/${uid}`, upd).catch(() => {});
  }

  // Host-only jobs: off-radar eliminations, catches for offline players, game end.
  _referee(phase, now) {
    const { meta, settings, players, catches } = this.s;
    if (phase === 'lobby' || meta.endedAt) return;
    for (const [uid, p] of Object.entries(players)) {
      if (!isAlive(p, uid, null)) continue;
      const c = catches?.[uid];
      if (c && (p.bot || now - c.at > 4000)) { this._applyCatch(uid, c); continue; }
      if (c) continue;
      if (!p.bot && phase === 'seeking' && settings.offRadarMin > 0) {
        const seen = Math.max(p.seen || 0, meta.hideEndsAt);
        if (now - seen > settings.offRadarMin * 60000) {
          this.store.update(`${this.base}/players/${uid}`, { status: 'offradar', outAt: now });
        }
      }
    }
    const alive = Object.entries(players).filter(([u, p]) => isAlive(p, u, catches)).length;
    if (now >= meta.endsAt) {
      this.store.update(`${this.base}/meta`, { endedAt: meta.endsAt, winner: alive > 0 ? 'hiders' : 'seekers' });
    } else if (alive === 0) {
      this.store.update(`${this.base}/meta`, { endedAt: now, winner: 'seekers' });
    }
  }

  // ─── Actions ───
  async catchHider(hid, code) {
    return this.store.catchHider(this.code, hid, this.me, String(code).trim());
  }

  async practiceTag(botId) {
    const secret = await this.store.get(`${this.base}/secrets/${botId}`);
    return this.store.catchHider(this.code, botId, this.me, secret);
  }

  async sendChat(channel, text) {
    const my = this.my;
    if (!my || !text.trim()) return;
    return this.store.push(`${this.base}/chat/${channel}`, { uid: this.me, name: my.name, text: text.trim().slice(0, 140), t: this.now() });
  }

  // Send a walkie-talkie clip. Clips are only for right now, so each one is
  // deleted after a minute, or straight away if I lose connection.
  async sendRadio(clip) {
    const my = this.my;
    if (!my || my.role !== 'seeker' || !clip) return null;
    const path = `${this.base}/radio`;
    const id = await this.store.push(path, { uid: this.me, name: my.name, t: this.now(), ms: clip.ms, d: clip.d });
    this.radioSeen.add(id);
    this.store.onDisconnect(`${path}/${id}`, null);
    setTimeout(() => this.store.remove(`${path}/${id}`).catch(() => {}), 60000);
    return id;
  }

  // ─── View model ───
  view() {
    const { meta, settings, players, catches } = this.s;
    const now = this.now();
    const phase = phaseOf(meta, now);
    const st = settings || DEFAULTS;
    const list = Object.entries(players || {}).map(([uid, p]) => ({ uid, ...p, alive: isAlive(p, uid, catches) }));
    const hiders = list.filter((p) => p.role === 'hider' || p.caughtBy);
    const alive = list.filter((p) => p.alive);
    const seekers = list.filter((p) => p.role === 'seeker');
    const k = meta ? pingIndex(meta, st, now) : -1;
    let ping = null;
    for (const kk of [k, k - 1]) {
      const entries = this.s.pings[kk];
      if (kk >= 0 && entries && Object.keys(entries).length) { ping = { k: kk, entries }; break; }
    }
    const area = meta && settings ? playArea(settings, meta, now) : null;
    const my = this.my;
    const locs = {};
    for (const [uid, l] of Object.entries(this.s.locs)) locs[uid] = { ...l, xy: toXY(l.lat, l.lng) };
    return {
      code: this.code,
      me: this.me,
      my: my ? { uid: this.me, ...my, alive: isAlive(my, this.me, catches) } : null,
      isHost: this.isHost,
      practice: this.practice,
      phase,
      now,
      meta,
      settings: st,
      list,
      hiders,
      alive,
      seekers,
      catches: catches || {},
      pingK: k,
      nextPing: meta ? nextPingAt(meta, st, now) : null,
      ping,
      area,
      outSince: this.outSince,
      secret: this.s.secret,
      locs,
      hd: this.s.hd,
      chat: this.s.chat,
      loaded: this.s.loaded,
    };
  }

  _render() {
    if (this.rafPending) return;
    this.rafPending = true;
    requestAnimationFrame(() => {
      this.rafPending = false;
      const v = this.view();
      this.listeners.forEach((cb) => cb(v));
    });
  }
}

// The latest ping as exact spots: [{ uid, name, xy, acc, z, t }], skipping
// hiders caught since. missing = hiders still in who didn't report.
export function pingDots(v) {
  const dots = [];
  if (!v.ping) return { dots, missing: 0 };
  for (const [uid, e] of Object.entries(v.ping.entries)) {
    if (e.r !== 'h' || e.lat == null) continue;
    const p = v.list.find((x) => x.uid === uid);
    if (!(p && p.alive)) continue;
    dots.push({ uid, name: p.name, xy: toXY(e.lat, e.lng), acc: e.acc || 0, z: e.z, t: e.t });
  }
  return { dots, missing: Math.max(0, v.alive.length - dots.length) };
}
