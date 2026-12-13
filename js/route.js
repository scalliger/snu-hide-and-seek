// Your route this game: recorded on your own phone, turned into a distance and a story image.
//
// Recording happens only on the phone (nothing is sent while you play). Only precise GPS is
// used, and a point is kept only after you've really moved a few metres, so standing still
// with a wobbling GPS doesn't add fake distance. At the end of the game the route is
// simplified and uploaded once (a few KB) so everyone can compare distances and routes.
import { CAMPUS } from './campus.js';
import { dist, simplify, bbox } from './geo.js';

const MAX_POINTS = 1500;

export class RouteRecorder {
  constructor(code) {
    this.key = `snuhs-route-${code}`;
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(this.key)); } catch { /* none */ }
    this.pts = saved?.pts || []; // [[x, y, t]]
    this.m = saved?.m || 0; // metres
    this.savedAt = 0;
  }

  // xy: filtered GPS position (campus metres), acc: its accuracy in metres.
  add(xy, acc, t) {
    const last = this.pts[this.pts.length - 1];
    const step = Math.max(6, Math.min(15, (acc || 5) * 1.2));
    if (last) {
      const d = dist(xy, last);
      if (d < step) return;
      // A long gap where the phone was off: count the straight line, but not if it's absurd.
      if (d > 2000) { this.pts.push([Math.round(xy[0]), Math.round(xy[1]), t]); this._save(t, true); return; }
      this.m += d;
    }
    this.pts.push([Math.round(xy[0]), Math.round(xy[1]), t]);
    this._save(t);
  }

  _save(t, force) {
    if (!force && t - this.savedAt < 8000) return;
    this.savedAt = t;
    try { localStorage.setItem(this.key, JSON.stringify({ pts: this.pts, m: Math.round(this.m) })); } catch { /* full */ }
  }

  flush() { this._save(Infinity, true); }
  get km() { return this.m / 1000; }
}

// Compact text form: "x,y;dx,dy;dx,dy…" in whole metres, simplified to at most MAX_POINTS points.
export function encodeRoute(pts) {
  let eps = 3;
  let line = simplify(pts.map((p) => [p[0], p[1]]), eps);
  while (line.length > MAX_POINTS) { eps *= 1.5; line = simplify(pts.map((p) => [p[0], p[1]]), eps); }
  let px = 0;
  let py = 0;
  return line.map(([x, y], i) => {
    const rx = Math.round(x);
    const ry = Math.round(y);
    const s = i === 0 ? `${rx},${ry}` : `${rx - px},${ry - py}`;
    px = rx; py = ry;
    return s;
  }).join(';');
}

export function decodeRoute(s) {
  if (!s) return [];
  let x = 0;
  let y = 0;
  return s.split(';').map((part, i) => {
    const [a, b] = part.split(',').map(Number);
    if (i === 0) { x = a; y = b; } else { x += a; y += b; }
    return [x, y];
  });
}

export const ROUTE_COLORS = [
  ['#3d9bff', 'Blue'], ['#ff4fd8', 'Pink'], ['#38f28a', 'Green'],
  ['#ffb020', 'Orange'], ['#ff3b5c', 'Red'], ['#ffffff', 'White'],
];

export const kmText = (km) => (km >= 10 ? km.toFixed(1) : km.toFixed(2));

const mix = (hex, to, t) => {
  const a = parseInt(hex.slice(1), 16);
  const b = parseInt(to.slice(1), 16);
  const ch = (s) => Math.round(((a >> s) & 255) * (1 - t) + ((b >> s) & 255) * t);
  return `rgb(${ch(16)}, ${ch(8)}, ${ch(0)})`;
};

// The story image (1080 × 1920): a very dim campus with your route glowing on top.
export async function drawStory(cv, { pts, color, km, line1, line2 }) {
  try {
    await Promise.all([
      document.fonts.load('900 120px Anybody'),
      document.fonts.load('700 40px "Atkinson Hyperlegible"'),
    ]);
  } catch { /* fall back to system fonts */ }
  const W = 1080;
  const H = 1920;
  cv.width = W;
  cv.height = H;
  const ctx = cv.getContext('2d');

  // Background
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#05070c');
  bg.addColorStop(1, '#0a0d15');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);
  const halo = ctx.createRadialGradient(W / 2, 930, 50, W / 2, 930, 720);
  halo.addColorStop(0, mix(color, '#05070c', 0.88));
  halo.addColorStop(1, 'rgba(5, 7, 12, 0)');
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, W, H);

  // Map frame: fit the route (at least ~450 m across so short routes still show context)
  const FX = 60, FY = 430, FW = 960, FH = 1010;
  const b = pts.length ? bbox(pts) : CAMPUS.box;
  const span = Math.max(450, b.w * 1.18, (b.h * 1.18 * FW) / FH);
  const s = FW / span;
  const cx = b.x0 + b.w / 2;
  const cy = b.y0 + b.h / 2;
  const P = ([x, y]) => [FX + FW / 2 + (x - cx) * s, FY + FH / 2 + (y - cy) * s];
  const poly = (ring) => { ctx.beginPath(); ring.forEach((p, i) => { const [a, c] = P(p); if (i) ctx.lineTo(a, c); else ctx.moveTo(a, c); }); };

  ctx.save();
  ctx.beginPath();
  ctx.roundRect(FX, FY, FW, FH, 40);
  ctx.clip();
  ctx.fillStyle = '#07090f';
  ctx.fillRect(FX, FY, FW, FH);
  poly(CAMPUS.boundary); ctx.closePath(); ctx.fillStyle = '#0d1018'; ctx.fill();
  for (const a of CAMPUS.areas) {
    poly(a.ring); ctx.closePath();
    ctx.fillStyle = a.kind === 'water' ? '#0b1422' : /forest|grass|park|scrub|meadow|pitch|garden/.test(a.kind) ? '#0c130f' : '#0f121a';
    ctx.fill();
  }
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#161b27';
  ctx.lineWidth = Math.max(3, 9 * s);
  for (const r of CAMPUS.roads) { poly(r.line); ctx.stroke(); }
  ctx.strokeStyle = '#121620';
  ctx.lineWidth = Math.max(1.5, 3 * s);
  for (const f of CAMPUS.paths) { poly(f); ctx.stroke(); }
  ctx.fillStyle = '#151a25';
  for (const bl of CAMPUS.buildings) { poly(bl.ring); ctx.closePath(); ctx.fill(); }
  ctx.setLineDash([10, 10]);
  ctx.strokeStyle = '#1c2230';
  ctx.lineWidth = 2.5;
  poly(CAMPUS.boundary); ctx.closePath(); ctx.stroke();
  ctx.setLineDash([]);

  // The route: a soft glow, the line, and a bright core
  if (pts.length >= 2) {
    const route = () => { ctx.beginPath(); pts.forEach((p, i) => { const [a, c] = P(p); if (i) ctx.lineTo(a, c); else ctx.moveTo(a, c); }); };
    ctx.shadowColor = color;
    ctx.shadowBlur = 34;
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.55;
    ctx.lineWidth = 16;
    route(); ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.shadowBlur = 18;
    ctx.lineWidth = 9;
    route(); ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = mix(color, '#ffffff', 0.5);
    ctx.lineWidth = 3;
    route(); ctx.stroke();
    // start: a ring; finish: a glowing dot
    const [sx, sy] = P(pts[0]);
    ctx.beginPath(); ctx.arc(sx, sy, 15, 0, Math.PI * 2); ctx.fillStyle = '#07090f'; ctx.fill();
    ctx.lineWidth = 6; ctx.strokeStyle = color; ctx.stroke();
    const [ex, ey] = P(pts[pts.length - 1]);
    ctx.shadowColor = color; ctx.shadowBlur = 30;
    ctx.beginPath(); ctx.arc(ex, ey, 18, 0, Math.PI * 2); ctx.fillStyle = color; ctx.fill();
    ctx.shadowBlur = 0;
    ctx.beginPath(); ctx.arc(ex, ey, 7, 0, Math.PI * 2); ctx.fillStyle = '#ffffff'; ctx.fill();
  }
  ctx.restore();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.roundRect(FX, FY, FW, FH, 40); ctx.stroke();

  // Words
  const text = (str, x, y, font, fill, align = 'left', stretch) => {
    ctx.font = font;
    if ('fontStretch' in ctx) ctx.fontStretch = stretch || 'normal';
    ctx.fillStyle = fill;
    ctx.textAlign = align;
    ctx.fillText(str, x, y);
  };
  text('SNU Hide & Seek', 80, 190, '700 40px "Atkinson Hyperlegible", sans-serif', mix(color, '#ffffff', 0.35));
  const kmStr = kmText(km);
  text(kmStr, 74, 380, '900 200px Anybody, sans-serif', '#ffffff', 'left', 'expanded');
  ctx.font = '900 200px Anybody, sans-serif';
  if ('fontStretch' in ctx) ctx.fontStretch = 'expanded';
  const w = ctx.measureText(kmStr).width;
  text('km', 74 + w + 22, 380, '900 76px Anybody, sans-serif', color, 'left', 'expanded');
  text(line1, 80, 1535, '700 44px "Atkinson Hyperlegible", sans-serif', '#f2f4f8');
  text(line2, 80, 1595, '400 36px "Atkinson Hyperlegible", sans-serif', '#8a92a6');
  text('Play: snu-hide-and-seek.web.app', 80, 1720, '700 38px "Atkinson Hyperlegible", sans-serif', mix(color, '#ffffff', 0.25));
  text('@_hardcoder_', 80, 1774, '400 32px "Atkinson Hyperlegible", sans-serif', '#6f778a');
}

// Opens the phone's share menu with the image (pick Instagram → Story).
// Returns false when the browser can't share files (the caller shows a save option instead).
export async function shareImage(cv) {
  const blob = await new Promise((r) => cv.toBlob(r, 'image/png'));
  const file = new File([blob], 'snu-hide-and-seek-route.png', { type: 'image/png' });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return { ok: true, blob }; } catch (e) { if (e.name === 'AbortError') return { ok: true, blob }; }
  }
  return { ok: false, blob };
}
