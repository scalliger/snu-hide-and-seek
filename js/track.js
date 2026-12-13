// Anonymous usage counts for the owner's private stats page (stats.html).
// Only counts are stored: an anonymous player id, the day, device type, and
// whether someone came from an invite link. No names, no locations.
// Everything here is best-effort: a failed write never affects the game.

const day = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

function device() {
  const ua = navigator.userAgent;
  if (/android/i.test(ua)) return 'android';
  if (/iphone|ipad|ipod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) return 'iphone';
  return 'computer';
}

const ok = (store) => store && store.kind === 'firebase' && store.uid;
const quiet = (p) => p && p.catch && p.catch(() => {});

export async function trackVisit(store, via) {
  if (!ok(store)) return;
  const d = day();
  const u = store.uid;
  quiet(store.set(`stats/daily/${d}/visitors/${u}`, true));
  try {
    const prev = await store.get(`stats/users/${u}`);
    if (!prev) await store.set(`stats/users/${u}`, { first: d, last: d, days: 1, dev: device(), via: via || 'direct' });
    else if (prev.last !== d) await store.update(`stats/users/${u}`, { last: d, days: (prev.days || 1) + 1 });
  } catch { /* ignore */ }
}

export function trackPlayer(store) {
  if (ok(store)) quiet(store.set(`stats/daily/${day()}/players/${store.uid}`, true));
}

export function trackPractice(store) {
  if (ok(store)) quiet(store.set(`stats/daily/${day()}/practice/${store.uid}`, true));
}

export function trackShare(store) {
  if (ok(store)) quiet(store.push(`stats/daily/${day()}/shares`, store.uid));
}

// The host cancelled during the head start: drop the game from the counts.
export function trackGameCancel(store, code, startAt) {
  if (!ok(store)) return;
  const d = new Date(startAt || Date.now());
  const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  quiet(store.remove(`stats/daily/${k}/games/${code}`));
  quiet(store.remove(`stats/games/${code}`));
}

export function trackGameStart(store, code, v) {
  if (!ok(store)) return;
  const hiders = v.list.filter((p) => p.role === 'hider').length;
  quiet(store.set(`stats/daily/${day()}/games/${code}`, true));
  quiet(store.set(`stats/games/${code}`, {
    at: store.now(),
    players: v.list.length,
    hiders,
    seekers: v.list.length - hiders,
    mode: v.settings.mode,
    area: v.settings.area?.type || 'campus',
    mins: v.settings.gameMin,
  }));
}

export function trackGameEnd(store, code, v) {
  if (!ok(store)) return;
  const end = v.meta.endedAt || v.meta.endsAt;
  quiet(store.update(`stats/games/${code}`, {
    ended: end,
    winner: v.meta.winner || (v.alive.length ? 'hiders' : 'seekers'),
    len: Math.max(0, Math.round((end - v.meta.hideEndsAt) / 60000)),
  }));
}
