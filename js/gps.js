// Location source: the phone's GPS, or a simulated walker for practice
// (tap the map to walk there). Positions are in campus metres [x, y].
//
// Phone GPS jumps around, so raw fixes go through a small Kalman filter:
// each new fix pulls the position in proportion to how sure the phone is
// about it (its accuracy) versus how far a person could have moved since.
// Wild fixes are ignored while a good recent one exists, and the app warns
// when the phone is only giving an approximate location.
//
// precise() says whether the current position is good enough to share or judge.
// A phone's first fix (or the first one after the screen was off) is often a rough
// "approximate" one, hundreds of metres off. The game never shares those, never
// reports them at a ping and never counts a player out of bounds because of one.
import { toXY, toLL } from './geo.js';

const listeners = new Set();
const state = {
  status: 'idle', // idle | waiting | ok | denied | unavailable | simulated
  xy: null,
  acc: null, // metres, after filtering
  rawAcc: null, // metres, what the phone reported last
  t: 0, // when the last fix arrived
  sim: false,
};
let watchId = null;
let simTarget = null;
let simTimer = null;
let wakeLock = null;
let kf = null; // { x, y, v (variance, m²), t }
let lastGood = 0; // time of the last fix better than 50 m
let jumps = []; // recent fixes that landed implausibly far from where we were

const SPEED = 4; // m/s a player might move (fast walk or jog)
const APPROX_M = 150; // worse than this = the phone is sharing an approximate location
const PRECISE_M = 80; // the filtered position must be at least this good to share it
const GOOD_WINDOW = 45000; // how long a good fix keeps vouching for the position

const emit = () => listeners.forEach((cb) => cb(state));

function onFix(p) {
  if (state.sim) return;
  const now = Date.now();
  const acc = Math.max(3, p.coords.accuracy || 50);
  const xy = toXY(p.coords.latitude, p.coords.longitude);
  state.rawAcc = acc;
  // Ignore a much worse fix if a good one arrived recently (a typical GPS glitch).
  if (kf && acc > 60 && now - lastGood < GOOD_WINDOW && acc > 3 * Math.sqrt(kf.v)) { emit(); return; }
  // A "teleport": a fix much further away than anyone could have moved. Phones do this
  // indoors (Wi-Fi positioning). Only believe it once the next fixes agree.
  if (kf && now - kf.t <= 60000 && now - lastGood < GOOD_WINDOW) {
    const d = Math.hypot(xy[0] - kf.x, xy[1] - kf.y);
    const dt = (now - kf.t) / 1000;
    const plausible = 3 * Math.sqrt(kf.v) + 2 * acc + SPEED * dt * 1.5 + 40;
    if (d > plausible) {
      jumps = jumps.filter((j) => now - j.t < 20000);
      jumps.push({ xy, t: now });
      // 3 fixes in a row, or 2 at least 4 s apart (phones that update slowly), all in the same place.
      const enough = jumps.length >= 3 || (jumps.length >= 2 && now - jumps[0].t >= 4000);
      const agree = enough && jumps.every((j) => Math.hypot(j.xy[0] - xy[0], j.xy[1] - xy[1]) < 2 * acc + 40);
      if (!agree) { emit(); return; }
      kf = null; // they agree: the player really is over there, start fresh
    }
    jumps = [];
  }
  if (acc <= 50) lastGood = now;
  if (!kf || now - kf.t > 60000) {
    kf = { x: xy[0], y: xy[1], v: acc * acc, t: now };
  } else {
    const dt = Math.max(0.2, (now - kf.t) / 1000);
    kf.v += dt * SPEED * SPEED;
    const r = acc * acc;
    const k = kf.v / (kf.v + r);
    kf.x += k * (xy[0] - kf.x);
    kf.y += k * (xy[1] - kf.y);
    kf.v = (1 - k) * kf.v;
    kf.t = now;
  }
  state.xy = [kf.x, kf.y];
  state.acc = Math.round(Math.sqrt(kf.v));
  state.t = now;
  state.status = 'ok';
  emit();
}

export const gps = {
  state,
  onChange(cb) {
    listeners.add(cb);
    return () => listeners.delete(cb);
  },
  // 'good' | 'weak' (over 30 m) | 'approx' (phone shares only a rough area) | 'stale' (no fix lately) | null
  quality() {
    if (state.sim || state.status !== 'ok') return null;
    if (Date.now() - state.t > 25000) return 'stale';
    if ((state.rawAcc || 0) > APPROX_M) return 'approx';
    if ((state.acc || 0) > 30) return 'weak';
    return 'good';
  },
  // Good enough to share with other players, report at a ping or judge in/out of bounds.
  precise() {
    if (state.sim) return !!state.xy;
    return state.status === 'ok' && !!state.xy && Date.now() - state.t < 25000
      && (state.acc ?? 999) <= PRECISE_M && (state.rawAcc ?? 999) <= APPROX_M;
  },
  start() {
    if (state.sim || watchId !== null) return;
    if (!('geolocation' in navigator)) {
      state.status = 'unavailable';
      emit();
      return;
    }
    state.status = 'waiting';
    emit();
    watchId = navigator.geolocation.watchPosition(
      onFix,
      (err) => {
        if (state.sim) return;
        if (err.code === 1) state.status = 'denied';
        else if (state.status !== 'ok') state.status = 'unavailable';
        emit();
      },
      // maximumAge 0: never reuse an old cached position.
      { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 },
    );
  },
  // Ask for location again (after the player changed their phone settings).
  retry() {
    if (state.sim) return;
    if (watchId !== null) navigator.geolocation.clearWatch(watchId);
    watchId = null;
    state.status = 'idle';
    this.start();
  },
  // Stops everything: real GPS and the practice walker. The next game starts clean.
  stop() {
    if (watchId !== null) navigator.geolocation.clearWatch(watchId);
    watchId = null;
    clearInterval(simTimer);
    simTimer = null;
    simTarget = null;
    state.sim = false;
    state.xy = null;
    state.acc = null;
    state.rawAcc = null;
    state.status = 'idle';
    kf = null;
    jumps = [];
    lastGood = 0;
    emit();
  },
  // Practice: you walk (fast) to wherever you tap.
  simulate(startXY) {
    if (watchId !== null) navigator.geolocation.clearWatch(watchId);
    watchId = null;
    kf = null;
    state.sim = true;
    state.status = 'simulated';
    state.xy = state.xy || startXY;
    state.acc = 5;
    state.rawAcc = 5;
    state.t = Date.now();
    clearInterval(simTimer);
    simTimer = setInterval(() => {
      state.t = Date.now();
      if (simTarget) {
        const speed = 5; // m/s, a jog
        const dx = simTarget[0] - state.xy[0];
        const dy = simTarget[1] - state.xy[1];
        const d = Math.hypot(dx, dy);
        const step = speed * 0.25;
        if (d <= step) {
          state.xy = simTarget;
          simTarget = null;
        } else state.xy = [state.xy[0] + (dx / d) * step, state.xy[1] + (dy / d) * step];
      }
      emit();
    }, 250);
    emit();
  },
  walkTo(xy) { simTarget = xy; },
  get target() { return simTarget; },
  // Real GPS from scratch: forgets any practice position.
  useReal() {
    this.stop();
    this.start();
  },
  latLng() { return state.xy ? toLL(state.xy) : null; },
  async keepAwake() {
    try {
      if ('wakeLock' in navigator && document.visibilityState === 'visible') {
        wakeLock = await navigator.wakeLock.request('screen');
      }
    } catch { /* not allowed, ignore */ }
  },
  releaseAwake() {
    try { wakeLock?.release(); } catch { /* ignore */ }
    wakeLock = null;
  },
};

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && wakeLock !== null) gps.keepAwake();
});
