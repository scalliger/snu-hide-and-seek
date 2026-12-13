// Decodes the OSM export and defines the game zones.
// To rename a zone or move something into a different area, edit ZONE_DEFS below.
import { RAW } from './campus-data.js';
import { toXY, centroid, distToRing, inRing, circleRing, bbox, dist } from './geo.js';

function decode(arr) {
  const pts = [];
  let a = 0;
  let b = 0;
  for (let i = 0; i < arr.length; i += 2) {
    a += arr[i];
    b += arr[i + 1];
    pts.push(toXY(28.5 + a / 1e5, 77.5 + b / 1e5));
  }
  return pts;
}

const boundary = decode(RAW.b);
const buildings = RAW.bl.map(([name, building, amenity, c]) => {
  const ring = decode(c);
  return { name, building, amenity, ring, c: centroid(ring) };
});
const areas = RAW.ar.map(([kind, name, c]) => {
  const ring = decode(c);
  return { kind, name, ring, c: centroid(ring) };
});
const roads = RAW.rd.map(([name, c]) => ({ name, line: decode(c) }));
const paths = RAW.ft.map((c) => decode(c));

export const CAMPUS = { boundary, buildings, areas, roads, paths, box: bbox(boundary) };

// Broad areas, used when the host picks "Areas" for zone detail.
export const GROUPS = {
  academic: 'Academic blocks',
  h1: 'Hostel 1 & DH1',
  h2: 'Hostel 2',
  h3: 'Hostel 3 & courts',
  west: 'West hostels & DH3',
  sports: 'Sports fields',
  north: 'North campus',
  south: 'South campus',
};

// Fine zones. Each picks its shapes out of the map data by name (or by a test).
const byName = (...names) => (f) => names.includes(f.name);
const ZONE_DEFS = [
  { id: 'blockA', name: 'Block A', group: 'academic', b: byName('Block A') },
  { id: 'blockB', name: 'Block B', group: 'academic', b: byName('Block B') },
  { id: 'blockC', name: 'Block C', group: 'academic', b: byName('Block C') },
  { id: 'blockD', name: 'Block D', group: 'academic', b: byName('Block D') },
  { id: 'library', name: 'Central Library', group: 'academic', b: byName('Central Library') },
  { id: 'annexe', name: 'Research Annexe', group: 'academic', b: byName('Research Annexe') },
  { id: 'mgmt', name: 'Management Block', group: 'academic', b: byName('Management Block') },
  { id: 'lake', name: 'Lake', group: 'academic', a: byName('Lake SNU') },
  { id: 'amphi', name: 'Amphitheatre', group: 'h1', a: byName('Amphitheatre') },
  { id: 'dh1', name: 'Dining Hall 1', group: 'h1', b: byName('Dining Hall 1') },
  { id: 'h1a', name: 'Hostel 1A', group: 'h1', b: byName('Hostel 1A') },
  { id: 'h1b', name: 'Hostel 1B', group: 'h1', b: byName('Hostel 1B') },
  { id: 'h1c', name: 'Hostel 1C', group: 'h1', b: byName('Hostel 1C') },
  { id: 'h2a', name: 'Hostel 2A', group: 'h2', b: byName('Hostel 2A') },
  { id: 'h2b', name: 'Hostel 2B', group: 'h2', b: byName('Hostel 2B') },
  { id: 'h2c', name: 'Hostel 2C', group: 'h2', b: byName('Hostel 2C') },
  { id: 'h3a', name: 'Hostel 3A', group: 'h3', b: byName('Hostel 3A') },
  { id: 'h3b', name: 'Hostel 3B', group: 'h3', b: byName('Hostel 3B') },
  { id: 'h3c', name: 'Hostel 3C', group: 'h3', b: byName('Hostel 3C') },
  { id: 'dh2', name: 'Dining Hall 2', group: 'h3', b: byName('Dining Hall 2') },
  {
    id: 'courts', name: 'Sports courts', group: 'h3',
    a: byName('Basketball Court', 'Volleyball Court', 'Tennis Courts', 'Basketball Courts', 'Squash Courts', 'Badminton Courts', 'Chess Garden'),
  },
  { id: 'shivaji', name: 'Shivaji Park', group: 'h3', a: byName('Shivaji park') },
  { id: 'dh3', name: 'Dining Hall 3', group: 'west', b: (f) => f.name === 'Dining Hall 3' && f.c[0] < 0 },
  { id: 'westh', name: 'DH3 hostels', group: 'west', b: (f) => f.building === 'dormitory' && !f.name && f.c[0] < -300 },
  { id: 'southh', name: 'South hostels', group: 'west', b: (f) => f.building === 'dormitory' && !f.name && f.c[0] >= -300 },
  { id: 'sportsc', name: 'Indoor Sports Complex', group: 'sports', b: byName('Indoor Sports Complex') },
  { id: 'football', name: 'Football Ground', group: 'sports', a: byName('Football Ground') },
  { id: 'cricket', name: 'Cricket Ground', group: 'sports', a: byName('Cricket Ground') },
  { id: 'golf', name: 'Golf Course', group: 'sports', a: byName('Golf Course') },
  { id: 'health', name: 'Health centre & Auctus', group: 'sports', b: byName('Health and wellness centre, SNU', 'Pharmacy', 'Auctus Supermarket') },
  { id: 'gate', name: 'Main gate', group: 'north', b: byName('Entrance Security Office', 'Shiv Nadar University Post Office') },
  { id: 'faculty', name: 'Faculty Residence', group: 'north', a: byName('Faculty Residence') },
  { id: 'greenh', name: 'Greenhouses', group: 'north', b: (f) => f.building === 'greenhouse' },
  { id: 'biopark', name: 'Biodiversity Park', group: 'south', a: byName('SNU Biodiversity Park') },
  { id: 'ground', name: 'South ground', group: 'south', a: byName('Ground') },
];

export const ZONES = ZONE_DEFS.map((d) => {
  const rings = [
    ...(d.b ? buildings.filter(d.b).map((f) => f.ring) : []),
    ...(d.a ? areas.filter(d.a).map((f) => f.ring) : []),
  ];
  const pts = rings.flat();
  const bb = bbox(pts);
  return { id: d.id, name: d.name, group: d.group, rings, anchor: [(bb.x0 + bb.x1) / 2, (bb.y0 + bb.y1) / 2] };
}).filter((z) => z.rings.length);

export const ZONE_BY_ID = Object.fromEntries(ZONES.map((z) => [z.id, z]));

// Anchor for a broad group: middle of its zones' anchors.
export const GROUP_ANCHORS = Object.fromEntries(
  Object.keys(GROUPS).map((g) => {
    const zs = ZONES.filter((z) => z.group === g);
    const a = zs.reduce((s, z) => [s[0] + z.anchor[0] / zs.length, s[1] + z.anchor[1] / zs.length], [0, 0]);
    return [g, a];
  }),
);

// Which zone is a point in or nearest to?
export function nearestZone(xy) {
  let best = null;
  let bestD = Infinity;
  for (const z of ZONES) {
    for (const r of z.rings) {
      const d = distToRing(xy, r);
      if (d < bestD) {
        bestD = d;
        best = z;
      }
    }
  }
  return { zone: best, d: bestD, inside: bestD === 0 };
}

// Zone key as reported in pings: fine zone id, or "g:<group>" for broad detail.
export function zoneKey(xy, detail) {
  const { zone } = nearestZone(xy);
  return detail === 'broad' ? 'g:' + zone.group : zone.id;
}

export function zoneLabel(key) {
  if (!key) return 'Unknown';
  if (key.startsWith('g:')) return GROUPS[key.slice(2)] || 'Unknown';
  return ZONE_BY_ID[key]?.name || 'Unknown';
}

export function zoneAnchor(key) {
  if (key.startsWith('g:')) return GROUP_ANCHORS[key.slice(2)];
  return ZONE_BY_ID[key]?.anchor;
}

export const CAMPUS_CENTER = centroid(boundary);

// A hand-drawn area is stored as a flat list: [lat0, lng0, lat1, lng1, ...].
export function shapeRing(pts) {
  const ring = [];
  for (let i = 0; i + 1 < (pts || []).length; i += 2) ring.push(toXY(pts[i], pts[i + 1]));
  return ring;
}

export function baseArea(settings) {
  const a = settings?.area;
  if (a?.type === 'circle') {
    const c = toXY(a.lat, a.lng);
    return { ring: circleRing(c, a.r), center: c, r: a.r };
  }
  if (a?.type === 'shape' && a.pts?.length >= 6) {
    const ring = shapeRing(a.pts);
    const c = centroid(ring);
    return { ring, center: c, r: Math.max(...ring.map((p) => dist(p, c))) };
  }
  const r = Math.max(...boundary.map((p) => dist(p, CAMPUS_CENTER)));
  return { ring: boundary, center: CAMPUS_CENTER, r };
}

// ─── Shrinking zone (same numbers as ShadowHunt) ───
// The zone is a circle that starts around the whole play area. Every few
// minutes after seeking starts it shrinks to 75% of its size, never below
// 80 m, around the same centre. Like Free Fire, each shrink closes in over
// one minute instead of jumping. You must be inside the play area AND the zone.
export const ZONE_FACTOR = 0.75;
export const ZONE_MIN_R = 80;
export const ZONE_CLOSE_MS = 60000;
export const shrinkMinOf = (st) => (st?.shrinkMin != null ? +st.shrinkMin : st?.shrink ? 10 : 0);

export function zoneAt(settings, meta, now) {
  const every = shrinkMinOf(settings) * 60000;
  if (!every) return null;
  const { center, r: r0 } = baseArea(settings);
  const rAt = (i) => Math.max(Math.min(ZONE_MIN_R, r0), r0 * ZONE_FACTOR ** i);
  const start = meta?.hideEndsAt ?? null;
  const t = start != null ? Math.min(now, (meta.endsAt ?? Infinity) - 1) - start : -1;
  const n = t < 0 ? 0 : Math.floor(t / every);
  const since = t < 0 ? Infinity : t - n * every;
  const closing = n > 0 && since < ZONE_CLOSE_MS && rAt(n) < rAt(n - 1);
  const r = closing ? rAt(n - 1) + (rAt(n) - rAt(n - 1)) * (since / ZONE_CLOSE_MS) : rAt(n);
  const nextAt = start != null ? start + (n + 1) * every : null;
  const ends = meta?.endsAt;
  const hasNext = rAt(n + 1) < rAt(n) - 0.5 && (ends == null || nextAt == null || nextAt < ends);
  return {
    c: center,
    r,
    next: hasNext ? rAt(n + 1) : null,
    nextAt: hasNext ? nextAt : null,
    closing,
    target: rAt(n),
    step: n,
    min: rAt(n) <= Math.min(ZONE_MIN_R, r0) + 0.5,
  };
}

// The play area at a moment in time: { ring, center, zone }.
export function playArea(settings, meta, now) {
  const { ring, center } = baseArea(settings);
  return { ring, center, zone: zoneAt(settings, meta, now) };
}

// Inside the play area, and inside the zone circle when there is one.
export const inPlay = (xy, area) => !!xy && !!area && inRing(xy, area.ring) && (!area.zone || dist(xy, area.zone.c) <= area.zone.r);

export const isInside = (xy, ring) => inRing(xy, ring);
