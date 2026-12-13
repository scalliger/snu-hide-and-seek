// Practice bots. They run on the host's phone and write to the local store
// exactly like real players would, so the whole game loop gets exercised.
import { ZONES, playArea, zoneKey, inPlay, CAMPUS_CENTER } from './campus.js';
import { toXY, toLL, dist } from './geo.js';
import { pingIndex, isAlive, newSecret, SIREN_QUIET_M } from './game.js';
import { gps } from './gps.js';

const NAMES = ['Aarav', 'Diya', 'Kabir', 'Meera', 'Rohan', 'Ananya', 'Ishaan', 'Tara', 'Vihaan', 'Zoya', 'Arjun', 'Saanvi'];

const jitter = (p, r) => {
  const a = Math.random() * Math.PI * 2;
  const d = Math.sqrt(Math.random()) * r;
  return [p[0] + Math.cos(a) * d, p[1] + Math.sin(a) * d];
};

export function makeBots(nHiders, nSeekers, startXY, now) {
  const names = [...NAMES].sort(() => Math.random() - 0.5);
  const out = {};
  const secrets = {};
  const locs = {};
  const mk = (role, i) => {
    const id = `bot-${role[0]}${i}`;
    out[id] = { name: names.pop(), role, status: 'in', online: true, seen: now, joinedAt: now, bot: true };
    secrets[id] = newSecret();
    const ll = toLL(jitter(startXY, 15));
    locs[id] = { lat: ll.lat, lng: ll.lng, acc: 5, t: now };
  };
  for (let i = 0; i < nHiders; i++) mk('hider', i);
  for (let i = 0; i < nSeekers; i++) mk('seeker', i);
  return { players: out, secrets, locs };
}

export class Bots {
  constructor(session) {
    this.session = session;
    this.state = {};
    this.lastK = -1;
    this.lastTick = 0;
  }
  stop() {}

  // A spot near a building, inside the safe area (which already allows for the next shrink).
  _pickHidingSpot(safe, near) {
    const options = ZONES.filter((z) => inPlay(z.anchor, safe) && (!near || dist(z.anchor, near) < 320));
    const pool = options.length ? options : ZONES.filter((z) => inPlay(z.anchor, safe));
    const z = pool[Math.floor(Math.random() * pool.length)];
    const base = z ? z.anchor : safe.zone ? safe.zone.c : CAMPUS_CENTER;
    for (let i = 0; i < 30; i++) {
      const p = jitter(base, z ? 30 : (safe.zone?.r || 60) * 0.6);
      if (inPlay(p, safe)) return p;
    }
    return safe.zone ? safe.zone.c : base;
  }

  tick(now, phase) {
    const s = this.session;
    const v = s.s;
    if (!v.meta || !v.players || phase === 'lobby' || phase === 'ended') return;
    const dt = this.lastTick ? Math.min(3, (now - this.lastTick) / 1000) : 1;
    this.lastTick = now;
    const settings = v.settings;
    const area = playArea(settings, v.meta, now);
    // Bots stay inside where the zone is heading, with a little margin.
    const safe = { ring: area.ring, zone: area.zone ? { c: area.zone.c, r: (area.zone.next ?? area.zone.r) * 0.9 } : null };
    const k = pingIndex(v.meta, settings, now);
    const newPing = k >= 0 && k > this.lastK;
    if (newPing) this.lastK = k;

    // Where is everyone (truth)? Bots read the local store directly.
    const truth = {};
    for (const [uid, l] of Object.entries(v.locs)) truth[uid] = toXY(l.lat, l.lng);
    if (gps.state.xy) truth[s.me] = gps.state.xy;

    const updates = {};
    const latestPing = v.pings[k] || v.pings[k - 1] || {};

    for (const [id, p] of Object.entries(v.players)) {
      if (!p.bot) continue;
      // A hider bot that first appears after the head start (seeker practice) is already hidden: it stays put.
      const b = (this.state[id] ||= { xy: truth[id] || CAMPUS_CENTER, target: p.role === 'hider' && phase === 'seeking' ? truth[id] || null : null, wander: 0 });
      const alive = isAlive(p, id, v.catches);

      if (p.role === 'hider') {
        if (!alive) continue;
        if (!b.target || (newPing && Math.random() < 0.3) || !inPlay(b.target, safe)) {
          b.target = this._pickHidingSpot(safe, b.target);
        }
        this._walk(b, phase === 'hiding' ? 2.2 : 1.4, dt);
      } else if (p.role === 'seeker' && p.status === 'in') {
        if (phase === 'hiding') { b.target = null; }
        else {
          // Look around: anyone alive within 30 m gets chased.
          let prey = null;
          let preyD = 35;
          for (const [uid, q] of Object.entries(v.players)) {
            if (!isAlive(q, uid, v.catches) || !truth[uid]) continue;
            const d = dist(truth[uid], b.xy);
            if (d < preyD) { prey = uid; preyD = d; }
          }
          if (prey) {
            b.target = truth[prey];
            if (preyD < 6) this._tag(id, prey);
            this._walk(b, 2.8, dt);
          } else {
            if (newPing || !b.target || b.wander <= 0) {
              // Head for the nearest exact ping spot, then search around it.
              const spots = Object.entries(latestPing)
                .filter(([uid, e]) => e.r === 'h' && e.lat != null && isAlive(v.players[uid] || {}, uid, v.catches))
                .map(([, e]) => toXY(e.lat, e.lng));
              if (spots.length && (newPing || Math.random() < 0.5)) {
                spots.sort((a, c) => dist(a, b.xy) - dist(c, b.xy));
                b.target = jitter(spots[Math.random() < 0.7 ? 0 : Math.floor(Math.random() * spots.length)], 20);
              } else b.target = jitter(b.target || b.xy, 60);
              b.wander = 8 + Math.random() * 12;
            }
            if (dist(b.xy, b.target) < 4) b.wander -= dt;
            this._walk(b, 2.4, dt);
          }
        }
      }
      const ll = toLL(b.xy);
      updates[`locs/${id}`] = { lat: ll.lat, lng: ll.lng, acc: 5, t: now };
      // Hider bots share which way they're walking, like real hiders.
      if (p.role === 'hider' && alive && phase === 'seeking' && settings.heading !== false) {
        const moving = !!b.target && dist(b.xy, b.target) > 3;
        const hb = moving ? Math.round(((Math.atan2(b.target[0] - b.xy[0], -(b.target[1] - b.xy[1])) * 180) / Math.PI + 360) % 360) : (b.hb ?? 0);
        b.hb = hb;
        updates[`hd/${id}`] = { b: hb, m: moving, t: now };
      }
      updates[`players/${id}/seen`] = now;
      if (newPing && phase === 'seeking') {
        if (p.role === 'seeker' && p.status === 'in') updates[`ss/${k}/${id}`] = { lat: ll.lat, lng: ll.lng, t: now };
        if (p.role === 'hider' && alive) updates[`pings/${k}/${id}`] = { lat: ll.lat, lng: ll.lng, acc: 5, z: zoneKey(b.xy, 'fine'), r: 'h', t: now };
      }
    }
    if (Object.keys(updates).length) s.store.update(s.base, updates);

    // Practice seekers can hear bot sirens that go off nearby.
    const me = v.players[s.me];
    if (newPing && phase === 'seeking' && settings.siren && me?.role === 'seeker' && me.status === 'in' && gps.state.xy) {
      const seekers = Object.entries(v.players).filter(([, q]) => q.role === 'seeker' && q.status === 'in').map(([uid]) => truth[uid] || this.state[uid]?.xy).filter(Boolean);
      let heard = null;
      for (const [id, p] of Object.entries(v.players)) {
        if (!p.bot || !isAlive(p, id, v.catches)) continue;
        const xy = this.state[id]?.xy;
        if (!xy || seekers.some((q) => dist(q, xy) < SIREN_QUIET_M)) continue;
        const d = dist(xy, gps.state.xy);
        if (d < 90 && (!heard || d < heard.d)) heard = { d, dx: xy[0] - gps.state.xy[0], dy: xy[1] - gps.state.xy[1] };
      }
      if (heard) setTimeout(() => s._event('hear', heard), 2000);
    }
  }

  _walk(b, speed, dt) {
    if (!b.target) return;
    const d = dist(b.xy, b.target);
    const step = speed * dt;
    if (d <= step) b.xy = b.target;
    else b.xy = [b.xy[0] + ((b.target[0] - b.xy[0]) / d) * step, b.xy[1] + ((b.target[1] - b.xy[1]) / d) * step];
  }

  async _tag(botId, hid) {
    const s = this.session;
    if (s.s.catches?.[hid]) return;
    const secret = await s.store.get(`${s.base}/secrets/${hid}`);
    try { await s.store.catchHider(s.code, hid, botId, secret); } catch { /* already caught */ }
  }
}
