// Reviews. Each review is saved in two places:
//   reviews/public/<id>  stars, words and the hour — anyone can read this (the review wall)
//   reviews/who/<id>     the same plus name and game — only the owner can read this
// The review box tells players exactly this, so nobody is misled.
import { FIREBASE_CONFIG } from './config.js';

const randomId = () => {
  const a = new Uint8Array(12);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join('');
};

// The wall shows the hour, not the minute, so a review can't be matched to whoever just left the game.
export const hourOf = (t) => Math.floor(t / 3600000) * 3600000;

export async function postReview(store, { game, stars, text, role, name }) {
  const id = randomId();
  const now = store.now();
  const words = (text || '').trim().slice(0, 400);
  const pub = { s: stars, t: hourOf(now) };
  const who = { uid: store.uid, n: name, g: game, s: stars, r: role, t: now };
  if (words) { pub.x = words; who.x = words; }
  await store.update('reviews', {
    [`by/${store.uid}/${game}`]: id,
    [`who/${id}`]: who,
    [`public/${id}`]: pub,
  });
  return id;
}

export async function alreadyReviewed(store, game) {
  try { return !!(await store.get(`reviews/by/${store.uid}/${game}`)); } catch { return false; }
}

// The wall reads straight from the database's web address: no sign-in needed.
export async function fetchWall(limit = 300) {
  if (!FIREBASE_CONFIG?.databaseURL) return [];
  const url = `${FIREBASE_CONFIG.databaseURL}/reviews/public.json?orderBy=%22t%22&limitToLast=${limit}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error('Could not load reviews');
  const data = (await res.json()) || {};
  return Object.entries(data).map(([id, r]) => ({ id, ...r })).sort((a, b) => b.t - a.t || (a.id < b.id ? 1 : -1));
}

export function summarize(list) {
  const dist = [0, 0, 0, 0, 0];
  let sum = 0;
  for (const r of list) { if (r.s >= 1 && r.s <= 5) { dist[r.s - 1]++; sum += r.s; } }
  const n = dist.reduce((a, b) => a + b, 0);
  return { n, avg: n ? sum / n : 0, dist };
}

export const starText = (n) => '★'.repeat(n) + '☆'.repeat(5 - n);
