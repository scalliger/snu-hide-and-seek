// The player card you get after a game: Gold or Holo for winners, a plain card for everyone else.
// Drawn on a canvas, both on its own (for the end screen) and on a 1080×1920 story picture.
import { CAMPUS } from './campus.js';
import { bbox } from './geo.js';

export const CW = 860;
export const CH = 1200;
export const GOLD = '#ffcf5a';
export const HOLO = 'holo';
const HOLO_STOPS = ['#ff6ad5', '#c774e8', '#8bd3ff', '#94f7c5', '#fff59d', '#ff9ecf'];

const SERIAL_NAME = { survivor: 'Survivor', last: 'Last standing', hunter: 'Hunter', top: 'Top hunter' };
const pad3 = (n) => String(n).padStart(3, '0');

// ─── Who gets which card ───
// Winners: hiders never found (Gold), the only hider left (Holo), seekers who found everyone
// (Gold), and the seeker who caught the most, at least 3 (Holo).
export function cardInfo(v, { km = 0, closest = null, serial = null } = {}) {
  const my = v.my;
  const me = v.list.find((p) => p.uid === v.me) || my;
  const aliveH = v.alive.filter((p) => p.role === 'hider');
  const winner = v.meta.winner || (aliveH.length ? 'hiders' : 'seekers');
  const catches = {};
  for (const c of Object.values(v.catches || {})) catches[c.by] = (catches[c.by] || 0) + 1;
  const mine = catches[v.me] || 0;
  const infected = my.role === 'seeker' && !!my.caughtBy;
  const hiderish = my.role === 'hider' || infected;
  const hidersAtStart = v.list.filter((p) => p.role === 'hider' || p.caughtBy).length;
  const end = v.meta.endedAt || v.meta.endsAt;
  const len = end - v.meta.hideEndsAt;
  const held = (me.caughtAt || me.outAt || end) - v.meta.hideEndsAt;
  const min = (ms) => Math.max(1, Math.round(ms / 60000));
  const mode = v.settings.mode === 'infection' ? 'Infection' : 'Classic';
  const date = new Date(v.meta.startAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

  let tier = 'normal', kind = null, title, sub, stamp = null, ribbon = null, result;
  if (my.role === 'hider' && my.alive && winner === 'hiders') {
    const last = aliveH.length === 1 && hidersAtStart >= 2;
    tier = last ? 'holo' : 'gold';
    kind = last ? 'last' : 'survivor';
    title = last ? 'LAST ONE STANDING' : 'NEVER FOUND';
    sub = last ? `The only hider left after ${min(len)} min` : `Hidden for all ${min(len)} min`;
    result = 'won';
  } else if (my.role === 'seeker' && !infected && winner === 'seekers') {
    const max = Math.max(0, ...Object.values(catches));
    const top = mine >= 3 && mine === max && Object.values(catches).filter((n) => n === max).length === 1;
    tier = top ? 'holo' : 'gold';
    kind = top ? 'top' : 'hunter';
    title = top ? 'TOP HUNTER' : 'HUNTER';
    sub = `Every hider found in ${min(len)} min`;
    result = 'won';
  } else if ((my.role === 'hider' && !my.alive && winner === 'hiders') || (infected && winner === 'seekers')) {
    ribbon = 'TEAM WIN';
    title = infected ? 'SWITCHED SIDES' : 'TEAM WIN';
    sub = infected ? `Caught, then hunted · ${mine} caught` : `You held out ${min(held)} min`;
    result = 'team';
  } else if (hiderish) {
    stamp = me.status === 'out' ? 'OUT' : me.status === 'offradar' ? 'OFF RADAR' : 'CAUGHT';
    title = 'SO CLOSE';
    sub = stamp === 'CAUGHT' ? `Found after ${min(held)} min` : stamp === 'OUT' ? 'Left the play area' : 'Location went off';
    result = 'lost';
  } else {
    title = 'THEY GOT AWAY';
    sub = `${aliveH.length} ${aliveH.length === 1 ? 'hider' : 'hiders'} stayed hidden`;
    result = 'lost';
  }
  const stats = hiderish
    ? [[kmStr(km), 'km walked'], [String(min(tier === 'normal' ? held : len)), 'min hidden'], closest ? [String(Math.max(1, Math.round(closest.d))), 'm closest call'] : ['–', 'closest call']]
    : [[kmStr(km), 'km walked'], [String(mine), 'caught'], [String(min(len)), 'min game']];
  if (infected) stats[2] = [String(mine), 'caught'];
  const foot = kind ? (v.practice ? 'PRACTICE' : serial ? `${SERIAL_NAME[kind].toUpperCase()} #${pad3(serial)}` : SERIAL_NAME[kind].toUpperCase())
    : v.practice ? 'PRACTICE' : `GAME ${v.code}`;
  return { tier, kind, title, sub, stamp, ribbon, result, stats, name: me.name || 'You', mode, date, foot, serial, winner, closest, practice: !!v.practice, hiderish, mine };
}
const kmStr = (km) => (km >= 10 ? km.toFixed(1) : km.toFixed(2));

export const tierColor = (info) => (info.tier === 'holo' ? HOLO : info.tier === 'gold' ? GOLD : null);
export const tierLabel = (info) => (info.tier === 'holo' ? 'Holo card' : info.tier === 'gold' ? 'Gold card' : 'Player card');

// ─── Drawing helpers ───
function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const hash = (str) => { let h = 2166136261; for (const c of String(str)) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; };
const mix = (hex, to, t) => {
  const a = parseInt(hex.slice(1), 16), b = parseInt(to.slice(1), 16);
  const ch = (s) => Math.round(((a >> s) & 255) * (1 - t) + ((b >> s) & 255) * t);
  return `rgb(${ch(16)},${ch(8)},${ch(0)})`;
};
const rr = (g, x, y, w, h, r) => { g.beginPath(); g.roundRect(x, y, w, h, r); };
const holoGrad = (g, x0, y0, x1, y1, stops = HOLO_STOPS) => { const gr = g.createLinearGradient(x0, y0, x1, y1); stops.forEach((c, i) => gr.addColorStop(i / (stops.length - 1), c)); return gr; };
function goldGrad(g, x0, y0, x1, y1) {
  const gr = g.createLinearGradient(x0, y0, x1, y1);
  [[0, '#6e4a10'], [0.16, '#f6d77a'], [0.32, '#b9862c'], [0.5, '#fff0b3'], [0.66, '#a87420'], [0.84, '#f2cf6a'], [1, '#6e4a10']].forEach(([o, c]) => gr.addColorStop(o, c));
  return gr;
}
function frameFill(g, tier, accent) {
  if (tier === 'gold') return goldGrad(g, 0, 0, CW, CH);
  if (tier === 'holo') return holoGrad(g, 0, 0, CW, CH);
  const gr = g.createLinearGradient(0, 0, CW, CH);
  gr.addColorStop(0, '#2a2e3a'); gr.addColorStop(0.5, '#151821'); gr.addColorStop(1, '#262a35');
  return gr;
}
const accentOf = (info, color) => (info.tier === 'gold' ? '#f6d77a' : info.tier === 'holo' ? '#e9d8ff' : color === HOLO ? '#c9a7ff' : color);
function fitFont(g, text, weight, family, max, width) {
  let size = max;
  g.font = `${weight} ${size}px ${family}`;
  while (g.measureText(text).width > width && size > 30) { size -= 2; g.font = `${weight} ${size}px ${family}`; }
  return size;
}
function sparkle(g, x, y, r) {
  g.beginPath();
  g.moveTo(x, y - r); g.quadraticCurveTo(x, y, x + r, y); g.quadraticCurveTo(x, y, x, y + r); g.quadraticCurveTo(x, y, x - r, y); g.quadraticCurveTo(x, y, x, y - r);
  g.fill();
}

const BRAND = 'Anybody, "Arial Black", system-ui, sans-serif';
const UI = 'Inter, "Inter Display", system-ui, sans-serif';

export async function cardFonts() {
  try {
    await Promise.all([document.fonts.load(`900 100px ${BRAND}`), document.fonts.load(`800 40px ${UI}`), document.fonts.load(`600 30px ${UI}`)]);
  } catch { /* system fonts are fine */ }
}

// The campus window with the route, catch marks and the closest-call ring
function mapWindow(g, x, y, w, h, { pts, color, marks = [], closest }) {
  const b = pts.length >= 2 ? bbox(pts) : CAMPUS.box;
  const span = Math.max(420, b.w * 1.25, (b.h * 1.25 * w) / h);
  const s = w / span;
  const cx = b.x0 + b.w / 2, cy = b.y0 + b.h / 2;
  const P = ([px, py]) => [x + w / 2 + (px - cx) * s, y + h / 2 + (py - cy) * s];
  const poly = (ring) => { g.beginPath(); ring.forEach((p, i) => { const [a, c] = P(p); if (i) g.lineTo(a, c); else g.moveTo(a, c); }); };
  g.save();
  rr(g, x, y, w, h, 30); g.clip();
  g.fillStyle = '#07090f'; g.fillRect(x, y, w, h);
  poly(CAMPUS.boundary); g.closePath(); g.fillStyle = '#0e111a'; g.fill();
  for (const a of CAMPUS.areas) { poly(a.ring); g.closePath(); g.fillStyle = a.kind === 'water' ? '#0b1422' : /forest|grass|park|scrub|meadow|pitch|garden/.test(a.kind) ? '#0c130f' : '#10131c'; g.fill(); }
  g.lineCap = 'round'; g.lineJoin = 'round';
  g.strokeStyle = '#181d2a'; g.lineWidth = Math.max(3, 9 * s); for (const r of CAMPUS.roads) { poly(r.line); g.stroke(); }
  g.strokeStyle = '#131824'; g.lineWidth = Math.max(1.5, 3 * s); for (const f of CAMPUS.paths) { poly(f); g.stroke(); }
  g.fillStyle = '#161b27'; for (const bl of CAMPUS.buildings) { poly(bl.ring); g.closePath(); g.fill(); }
  if (pts.length >= 2) {
    const stroke = color === HOLO ? holoGrad(g, x, y, x + w, y + h) : color;
    const glow = color === HOLO ? '#c9a7ff' : color;
    const line = () => { g.beginPath(); pts.forEach((p, i) => { const [a, c] = P(p); if (i) g.lineTo(a, c); else g.moveTo(a, c); }); };
    g.shadowColor = glow; g.shadowBlur = 30; g.strokeStyle = stroke; g.globalAlpha = 0.5; g.lineWidth = 14; line(); g.stroke();
    g.globalAlpha = 1; g.shadowBlur = 14; g.lineWidth = 8; line(); g.stroke();
    g.shadowBlur = 0; g.strokeStyle = 'rgba(255,255,255,0.7)'; g.lineWidth = 2.5; line(); g.stroke();
    const [sx, sy] = P(pts[0]);
    g.beginPath(); g.arc(sx, sy, 13, 0, Math.PI * 2); g.fillStyle = '#07090f'; g.fill(); g.lineWidth = 5; g.strokeStyle = stroke; g.stroke();
    const [ex, ey] = P(pts[pts.length - 1]);
    g.shadowColor = glow; g.shadowBlur = 26; g.beginPath(); g.arc(ex, ey, 15, 0, Math.PI * 2); g.fillStyle = stroke; g.fill();
    g.shadowBlur = 0; g.beginPath(); g.arc(ex, ey, 6, 0, Math.PI * 2); g.fillStyle = '#fff'; g.fill();
  } else {
    g.fillStyle = 'rgba(255,255,255,0.35)'; g.font = `600 30px ${UI}`; g.textAlign = 'center';
    g.fillText('No route recorded this game', x + w / 2, y + h / 2); g.textAlign = 'left';
  }
  if (closest?.xy) {
    const [qx, qy] = P(closest.xy);
    g.strokeStyle = '#ffb020'; g.lineWidth = 4; g.setLineDash([8, 7]);
    g.beginPath(); g.arc(qx, qy, 30, 0, Math.PI * 2); g.stroke(); g.setLineDash([]);
    g.font = `800 26px ${UI}`; g.fillStyle = '#ffb020';
    const label = `${Math.max(1, Math.round(closest.d))} m`;
    g.lineWidth = 6; g.strokeStyle = 'rgba(5,6,11,0.85)'; g.strokeText(label, qx + 38, qy + 9); g.fillText(label, qx + 38, qy + 9);
  }
  for (const m of marks) {
    const [mx, my] = P(m);
    g.save(); g.translate(mx, my);
    g.shadowColor = '#ff3b30'; g.shadowBlur = 16;
    g.strokeStyle = '#ff3b30'; g.lineWidth = 7; g.lineCap = 'round';
    g.beginPath(); g.moveTo(-13, -13); g.lineTo(13, 13); g.moveTo(13, -13); g.lineTo(-13, 13); g.stroke();
    g.restore();
  }
  g.restore();
  g.strokeStyle = 'rgba(255,255,255,0.1)'; g.lineWidth = 2; rr(g, x, y, w, h, 30); g.stroke();
}

function rubberStamp(g, text, x, y, seed) {
  const r = rng(seed);
  g.save(); g.translate(x, y); g.rotate(-0.22);
  g.font = `900 ${text.length > 6 ? 76 : 104}px ${BRAND}`;
  const tw = g.measureText(text).width;
  const w = tw + 70, h = text.length > 6 ? 120 : 150;
  const c = document.createElement('canvas');
  c.width = w + 20; c.height = h + 20;
  const s = c.getContext('2d');
  s.translate(10, 10);
  s.strokeStyle = '#ff3b30'; s.fillStyle = '#ff3b30';
  s.lineWidth = 9; rr(s, 0, 0, w, h, 18); s.stroke();
  s.lineWidth = 3; rr(s, 12, 12, w - 24, h - 24, 10); s.stroke();
  s.font = g.font; s.textBaseline = 'middle'; s.textAlign = 'center'; s.fillText(text, w / 2, h / 2 + 4);
  // worn ink
  s.globalCompositeOperation = 'destination-out';
  for (let i = 0; i < 260; i++) { s.globalAlpha = 0.25 + r() * 0.6; s.beginPath(); s.arc(r() * w, r() * h, 1 + r() * 3.5, 0, Math.PI * 2); s.fill(); }
  g.globalAlpha = 0.92;
  g.drawImage(c, -w / 2 - 10, -h / 2 - 10);
  g.restore();
}

function cornerRibbon(g, text) {
  g.save();
  rr(g, 0, 0, CW, CH, 56); g.clip();
  g.translate(CW - 150, 150); g.rotate(Math.PI / 4);
  g.shadowColor = 'rgba(0,0,0,0.5)'; g.shadowBlur = 16;
  g.fillStyle = goldGrad(g, -260, 0, 260, 0); g.fillRect(-260, -34, 520, 68);
  g.shadowBlur = 0;
  g.fillStyle = '#3a2706'; g.font = `900 34px ${BRAND}`; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(text, 0, 2);
  g.restore();
}

// The front of the card, drawn at (0,0) to (CW,CH)
export function drawCardFront(g, info, { pts = [], color, marks = [] } = {}) {
  const seed = hash(info.name + info.foot + info.title);
  const r = rng(seed);
  const accent = accentOf(info, color);
  g.save();
  // frame
  rr(g, 0, 0, CW, CH, 56); g.fillStyle = frameFill(g, info.tier, accent); g.fill();
  if (info.tier === 'normal') { g.strokeStyle = color === HOLO ? '#c9a7ff' : color; g.globalAlpha = 0.85; g.lineWidth = 4; rr(g, 9, 9, CW - 18, CH - 18, 48); g.stroke(); g.globalAlpha = 1; }
  // panel
  const F = 24;
  rr(g, F, F, CW - 2 * F, CH - 2 * F, 40);
  const pg = g.createLinearGradient(0, F, 0, CH - F);
  pg.addColorStop(0, info.tier === 'gold' ? '#14100a' : '#0d0f17'); pg.addColorStop(1, info.tier === 'gold' ? '#0a0805' : '#07080d');
  g.fillStyle = pg; g.fill();
  g.strokeStyle = 'rgba(255,255,255,0.12)'; g.lineWidth = 2; g.stroke();
  // header: brand + tier chip
  g.textBaseline = 'alphabetic';
  g.font = `800 30px ${BRAND}`; g.fillStyle = accent;
  if ('letterSpacing' in g) g.letterSpacing = '2px';
  g.fillText('SNU HIDE & SEEK', 66, 98);
  if ('letterSpacing' in g) g.letterSpacing = '0px';
  const chip = info.ribbon ? '' : info.tier === 'normal' ? info.mode.toUpperCase() : info.tier.toUpperCase();
  g.font = `900 26px ${BRAND}`;
  if (chip) {
  const cwid = g.measureText(chip).width + 40;
  rr(g, CW - 66 - cwid, 64, cwid, 46, 23);
  g.fillStyle = info.tier === 'gold' ? goldGrad(g, CW - 66 - cwid, 64, CW - 66, 110) : info.tier === 'holo' ? holoGrad(g, CW - 66 - cwid, 64, CW - 66, 110) : 'rgba(255,255,255,0.1)';
  g.fill();
  g.fillStyle = info.tier === 'normal' ? '#e8eaf0' : '#1b1203'; g.textAlign = 'center'; g.fillText(chip, CW - 66 - cwid / 2, 97); g.textAlign = 'left';
  }
  // title
  const size = fitFont(g, info.title, 900, BRAND, 96, CW - 132);
  g.fillStyle = info.tier === 'gold' ? goldGrad(g, 66, 150, CW - 66, 250) : info.tier === 'holo' ? holoGrad(g, 66, 150, CW - 66, 260) : '#ffffff';
  if (info.tier !== 'normal') { g.shadowColor = info.tier === 'gold' ? 'rgba(246,215,122,0.45)' : 'rgba(201,167,255,0.55)'; g.shadowBlur = 24; }
  g.fillText(info.title, 66, 150 + size * 0.86);
  g.shadowBlur = 0;
  // name + line
  g.font = `800 40px ${UI}`; g.fillStyle = '#f4f5fa';
  const ny = 150 + size + 54;
  g.fillText(info.name, 66, ny);
  const nw = g.measureText(info.name).width;
  g.font = `500 32px ${UI}`; g.fillStyle = '#9aa1b2';
  g.fillText(`  ·  ${info.sub}`, 66 + nw, ny);
  // map
  const my0 = ny + 36;
  const mh = 880 - my0;
  mapWindow(g, 50, my0, CW - 100, mh, { pts, color, marks, closest: info.hiderish ? info.closest : null });
  if (info.stamp) rubberStamp(g, info.stamp, CW / 2, my0 + mh / 2, seed);
  // stats
  const sy = 912, sh = 150, gap = 16, sw = (CW - 100 - gap * 2) / 3;
  info.stats.forEach(([val, label], i) => {
    const x = 50 + i * (sw + gap);
    rr(g, x, sy, sw, sh, 26);
    g.fillStyle = 'rgba(255,255,255,0.055)'; g.fill();
    g.strokeStyle = 'rgba(255,255,255,0.09)'; g.lineWidth = 2; g.stroke();
    const vs = fitFont(g, val, 900, BRAND, 66, sw - 30);
    g.fillStyle = i === 0 ? (info.tier === 'normal' ? (color === HOLO ? '#e9d8ff' : '#fff') : accent) : '#ffffff';
    g.textAlign = 'center'; g.fillText(val, x + sw / 2, sy + 30 + vs * 0.8);
    g.font = `600 25px ${UI}`; g.fillStyle = '#8b92a3'; g.fillText(label, x + sw / 2, sy + sh - 24);
    g.textAlign = 'left';
  });
  // footer
  g.font = `500 27px ${UI}`; g.fillStyle = '#7d8496';
  g.fillText(`${info.mode} · ${info.date}`, 66, 1128);
  g.font = `900 27px ${BRAND}`; g.fillStyle = info.tier === 'normal' ? '#c9ccd6' : accent; g.textAlign = 'right';
  g.fillText(info.foot, CW - 66, 1128); g.textAlign = 'left';
  // foil: a soft sheen and a few sparkles on Gold and Holo
  if (info.tier !== 'normal') {
    g.save();
    rr(g, 0, 0, CW, CH, 56); g.clip();
    const sh2 = g.createLinearGradient(0, 0, CW, CH);
    sh2.addColorStop(0.28, 'rgba(255,255,255,0)'); sh2.addColorStop(0.4, 'rgba(255,255,255,0.16)'); sh2.addColorStop(0.46, 'rgba(255,255,255,0.03)'); sh2.addColorStop(0.6, 'rgba(255,255,255,0)');
    g.fillStyle = sh2; g.fillRect(0, 0, CW, CH);
    if (info.tier === 'holo') {
      g.globalCompositeOperation = 'overlay'; g.globalAlpha = 0.22;
      g.fillStyle = holoGrad(g, CW, 0, 0, CH, [...HOLO_STOPS, ...HOLO_STOPS]); g.fillRect(0, 0, CW, CH);
      g.globalCompositeOperation = 'source-over'; g.globalAlpha = 1;
    }
    g.fillStyle = 'rgba(255,255,255,0.85)';
    for (let i = 0; i < (info.tier === 'holo' ? 16 : 9); i++) {
      const edge = r() < 0.6;
      const x = edge ? (r() < 0.5 ? 6 + r() * 16 : CW - 22 + r() * 16) : 60 + r() * (CW - 120);
      const y = edge ? 40 + r() * (CH - 80) : r() < 0.5 ? 30 + r() * 10 : CH - 40 + r() * 10;
      g.globalAlpha = 0.5 + r() * 0.5; sparkle(g, x, y, 4 + r() * 9);
    }
    g.restore();
  }
  if (info.ribbon) cornerRibbon(g, info.ribbon);
  g.restore();
}

// The back of the card (for the flip when a winner's card is revealed)
export function drawCardBack(g, info) {
  g.save();
  rr(g, 0, 0, CW, CH, 56); g.fillStyle = frameFill(g, info.tier, GOLD); g.fill();
  const F = 24;
  rr(g, F, F, CW - 2 * F, CH - 2 * F, 40); g.fillStyle = '#0b0c12'; g.fill(); g.clip();
  const accent = info.tier === 'gold' ? '#f6d77a' : info.tier === 'holo' ? '#e9d8ff' : '#ff4fd8';
  g.strokeStyle = 'rgba(255,255,255,0.05)'; g.lineWidth = 2;
  for (let i = -CH; i < CW + CH; i += 34) { g.beginPath(); g.moveTo(i, 0); g.lineTo(i - CH, CH); g.stroke(); }
  // the ping ripple
  const cx = CW / 2, cy = CH / 2 - 60;
  for (let i = 0; i < 4; i++) { g.globalAlpha = 0.85 - i * 0.18; g.strokeStyle = accent; g.lineWidth = 6 - i; g.beginPath(); g.arc(cx, cy, 70 + i * 62, 0, Math.PI * 2); g.stroke(); }
  g.globalAlpha = 1; g.shadowColor = accent; g.shadowBlur = 40; g.fillStyle = accent; g.beginPath(); g.arc(cx, cy, 34, 0, Math.PI * 2); g.fill(); g.shadowBlur = 0;
  g.textAlign = 'center'; g.fillStyle = '#ffffff'; g.font = `900 64px ${BRAND}`; g.fillText('HIDE & SEEK', cx, cy + 380);
  g.font = `600 30px ${UI}`; g.fillStyle = 'rgba(255,255,255,0.55)'; g.fillText('Shiv Nadar University campus', cx, cy + 430);
  g.restore();
}

// Just the card, for the end screen
export function drawCard(cv, info, opts) {
  cv.width = CW; cv.height = CH;
  const g = cv.getContext('2d');
  g.clearRect(0, 0, CW, CH);
  drawCardFront(g, info, opts);
}

// The 1080×1920 story picture: the card lying on a dark surface, slightly turned, with its glow
export function drawCardStory(cv, info, opts) {
  const W = 1080, H = 1920;
  cv.width = W; cv.height = H;
  const g = cv.getContext('2d');
  const accent = info.tier === 'gold' ? '#f6c75a' : info.tier === 'holo' ? '#b58cff' : opts.color === HOLO ? '#b58cff' : opts.color;
  const bg = g.createLinearGradient(0, 0, 0, H); bg.addColorStop(0, '#06070c'); bg.addColorStop(1, '#0b0d15');
  g.fillStyle = bg; g.fillRect(0, 0, W, H);
  const halo = g.createRadialGradient(W / 2, 930, 60, W / 2, 930, 820);
  halo.addColorStop(0, mix(accent.startsWith('#') ? accent : '#b58cff', '#06070c', info.tier === 'normal' ? 0.8 : 0.62)); halo.addColorStop(1, 'rgba(6,7,12,0)');
  g.fillStyle = halo; g.fillRect(0, 0, W, H);
  if (info.tier === 'holo') {
    for (const [x, y, c] of [[300, 620, 'rgba(255,106,213,0.22)'], [800, 1000, 'rgba(139,211,255,0.2)'], [420, 1350, 'rgba(148,247,197,0.16)']]) {
      const h2 = g.createRadialGradient(x, y, 20, x, y, 560); h2.addColorStop(0, c); h2.addColorStop(1, 'rgba(6,7,12,0)');
      g.fillStyle = h2; g.fillRect(0, 0, W, H);
    }
  }
  // light rays
  g.save(); g.globalAlpha = info.tier === 'normal' ? 0.05 : 0.09; g.fillStyle = '#ffffff';
  for (let i = 0; i < 7; i++) { g.beginPath(); const a = -1.2 + i * 0.4; g.moveTo(W / 2, 930); g.lineTo(W / 2 + Math.cos(a) * 1400, 930 + Math.sin(a) * 1400); g.lineTo(W / 2 + Math.cos(a + 0.08) * 1400, 930 + Math.sin(a + 0.08) * 1400); g.fill(); }
  g.restore();
  // above the card
  if (info.tier !== 'normal') {
    g.textAlign = 'center'; g.font = `800 38px ${UI}`;
    const txt = info.tier === 'holo' ? 'Holo card · the rarest in the game' : 'Gold card · winners only';
    g.fillStyle = info.tier === 'gold' ? '#f6d77a' : '#e9d8ff'; g.fillText(txt, W / 2, 222); g.textAlign = 'left';
  }
  // the card, turned a little, with a real shadow
  const scale = 0.98;
  g.save();
  g.translate(W / 2, 930); g.rotate(-0.045); g.scale(scale, scale); g.translate(-CW / 2, -CH / 2);
  g.shadowColor = 'rgba(0,0,0,0.7)'; g.shadowBlur = 70; g.shadowOffsetY = 36;
  rr(g, 0, 0, CW, CH, 56); g.fillStyle = '#000'; g.fill();
  g.shadowColor = info.tier === 'normal' ? 'rgba(0,0,0,0)' : accent; g.shadowBlur = 90; g.shadowOffsetY = 0; g.fill();
  g.shadowColor = 'transparent'; g.shadowBlur = 0;
  drawCardFront(g, info, opts);
  g.restore();
  // below
  g.textAlign = 'center';
  g.font = `800 40px ${UI}`; g.fillStyle = '#f2f4f8'; g.fillText('Play: snu-hide-and-seek.web.app', W / 2, 1690);
  g.font = `500 32px ${UI}`; g.fillStyle = '#7d8496'; g.fillText('@_hardcoder_', W / 2, 1746);
  g.textAlign = 'left';
}
