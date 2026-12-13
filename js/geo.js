// Flat-earth geometry around the SNU campus. All game maths runs in metres:
// x grows east, y grows south (so it maps straight onto screen space).

export const ORIGIN = { lat: 28.5257, lng: 77.5745 };
const KX = Math.cos((ORIGIN.lat * Math.PI) / 180) * 111320;
const KY = 110574;

export const toXY = (lat, lng) => [(lng - ORIGIN.lng) * KX, (ORIGIN.lat - lat) * KY];
export const toLL = ([x, y]) => ({ lat: ORIGIN.lat - y / KY, lng: ORIGIN.lng + x / KX });

export const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

export function inRing([x, y], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function distToSeg(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const L = dx * dx + dy * dy;
  let t = L ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

// Distance from a point to the edge of a ring.
export function distToEdge(p, ring) {
  let d = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) d = Math.min(d, distToSeg(p, ring[j], ring[i]));
  return d;
}

// 0 when inside, otherwise metres to the nearest edge.
export const distToRing = (p, ring) => (inRing(p, ring) ? 0 : distToEdge(p, ring));

export function ringArea(ring) {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  return a / 2;
}

export function centroid(ring) {
  const A = ringArea(ring);
  if (Math.abs(A) < 1e-6) {
    const n = ring.length;
    return [ring.reduce((s, p) => s + p[0], 0) / n, ring.reduce((s, p) => s + p[1], 0) / n];
  }
  let cx = 0;
  let cy = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const f = ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
    cx += (ring[j][0] + ring[i][0]) * f;
    cy += (ring[j][1] + ring[i][1]) * f;
  }
  return [cx / (6 * A), cy / (6 * A)];
}

export const scaleRing = (ring, c, s) => ring.map(([x, y]) => [c[0] + (x - c[0]) * s, c[1] + (y - c[1]) * s]);

export function circleRing(c, r, n = 72) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    out.push([c[0] + Math.cos(a) * r, c[1] + Math.sin(a) * r]);
  }
  return out;
}

export function bbox(points) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of points) {
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
  }
  return { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0 };
}

// Random point inside a ring (rejection sampling).
export function randomPointIn(ring, rand = Math.random) {
  const b = bbox(ring);
  for (let i = 0; i < 400; i++) {
    const p = [b.x0 + rand() * b.w, b.y0 + rand() * b.h];
    if (inRing(p, ring)) return p;
  }
  return centroid(ring);
}

export const ringPath = (ring) => 'M' + ring.map(([x, y]) => x.toFixed(1) + ' ' + y.toFixed(1)).join('L') + 'Z';
export const linePath = (line) => 'M' + line.map(([x, y]) => x.toFixed(1) + ' ' + y.toFixed(1)).join('L');

// Douglas–Peucker line simplification (eps in metres).
export function simplify(pts, eps) {
  if (pts.length < 3) return pts.slice();
  let dmax = 0;
  let idx = 0;
  const a = pts[0];
  const b = pts[pts.length - 1];
  for (let i = 1; i < pts.length - 1; i++) {
    const d = distToSeg(pts[i], a, b);
    if (d > dmax) { dmax = d; idx = i; }
  }
  if (dmax <= eps) return [a, b];
  const left = simplify(pts.slice(0, idx + 1), eps);
  const right = simplify(pts.slice(idx), eps);
  return left.slice(0, -1).concat(right);
}
