// Orienteering-style SVG map of the campus with pan, pinch-zoom and tap.
// World units are metres (see geo.js); markers and labels stay a fixed
// screen size by counter-scaling.
import { CAMPUS } from './campus.js';
import { ringPath, linePath, bbox } from './geo.js';

const NS = 'http://www.w3.org/2000/svg';
const el = (tag, attrs = {}, parent) => {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (parent) parent.appendChild(n);
  return n;
};

const AREA_CLASS = {
  grass: 'a-open', park: 'a-open', recreation_ground: 'a-open', golf_course: 'a-open',
  pitch: 'a-pitch', forest: 'a-forest', scrub: 'a-scrub', water: 'a-water',
  parking: 'a-paved', theatre: 'a-paved', residential: 'a-private', construction: 'a-forbidden',
};
const AREA_ORDER = ['a-private', 'a-open', 'a-forest', 'a-scrub', 'a-paved', 'a-pitch', 'a-water', 'a-forbidden'];
const MINOR = new Set(['Basketball Court', 'Volleyball Court', 'Tennis Courts', 'Basketball Courts', 'Squash Courts', 'Badminton Courts', 'Chess Garden', 'Pharmacy', 'Auctus Supermarket', 'Shiv Nadar University Post Office', 'Entrance Security Office', 'Parking 1', 'Amphitheatre']);
const KEY = new Set(['Block A', 'Block B', 'Block C', 'Block D', 'Central Library', 'Lake SNU', 'Cricket Ground', 'Football Ground', 'Golf Course', 'Indoor Sports Complex', 'SNU Biodiversity Park', 'Faculty Residence', 'Management Block', 'Research Annexe']);
const SHORT = { 'Health and wellness centre, SNU': 'Health centre', 'Shiv Nadar University Post Office': 'Post office', 'Entrance Security Office': 'Main gate', 'Hostels (under construction)': 'Construction', 'Lake SNU': 'Lake' };

export class CampusMap {
  constructor(container, { interactive = true } = {}) {
    this.c = container;
    this.svg = el('svg', { class: 'map-svg', role: 'img', 'aria-label': 'Map of the Shiv Nadar University campus' }, container);
    const defs = el('defs', {}, this.svg);
    this.patOob = el('pattern', { id: 'p-oob', patternUnits: 'userSpaceOnUse', width: 9, height: 9 }, defs);
    el('rect', { width: 9, height: 9, class: 'pat-oob-bg' }, this.patOob);
    el('rect', { x: 0, width: 1.8, height: 9, class: 'pat-oob' }, this.patOob);
    this.patOlive = el('pattern', { id: 'p-olive', patternUnits: 'userSpaceOnUse', width: 6, height: 6 }, defs);
    el('rect', { width: 6, height: 6, class: 'pat-olive-bg' }, this.patOlive);
    el('rect', { width: 2.4, height: 6, class: 'pat-olive' }, this.patOlive);

    this.world = el('g', {}, this.svg);
    this.gBase = el('g', { class: 'm-base' }, this.world);
    this.gOverlay = el('g', { class: 'm-overlay' }, this.world);
    this.gLabels = el('g', { class: 'm-labels' }, this.world);
    this.gPings = el('g', { class: 'm-pings' }, this.world);
    this.gMarkers = el('g', { class: 'm-markers' }, this.world);
    this.gFlash = el('g', { class: 'm-flash' }, this.world);
    this.scaled = []; // [node, x, y] counter-scaled items
    this.v = { s: 0.4, tx: 0, ty: 0 };
    this.tapCbs = new Set();
    this._drawBase();
    this._ro = new ResizeObserver(() => this._resize());
    this._ro.observe(container);
    if (interactive) this._bindGestures();
    this._resize(true);
  }

  destroy() { this._ro.disconnect(); this.svg.remove(); }

  _drawBase() {
    const g = this.gBase;
    const b = CAMPUS.box;
    el('rect', { x: b.x0 - 3000, y: b.y0 - 3000, width: b.w + 6000, height: b.h + 6000, class: 'm-off' }, g);
    el('path', { d: ringPath(CAMPUS.boundary), class: 'm-paper' }, g);
    const byClass = {};
    for (const a of CAMPUS.areas) (byClass[AREA_CLASS[a.kind] || 'a-open'] ||= []).push(a);
    for (const cls of AREA_ORDER) for (const a of byClass[cls] || []) el('path', { d: ringPath(a.ring), class: 'area ' + cls }, g);
    const roads = CAMPUS.roads.map((r) => linePath(r.line)).join('');
    el('path', { d: roads, class: 'road-casing' }, g);
    el('path', { d: roads, class: 'road-fill' }, g);
    el('path', { d: CAMPUS.paths.map(linePath).join(''), class: 'footpath' }, g);
    for (const bl of CAMPUS.buildings) el('path', { d: ringPath(bl.ring), class: 'building' + (bl.building === 'greenhouse' ? ' greenhouse' : '') }, g);
    el('path', { d: ringPath(CAMPUS.boundary), class: 'm-fence' }, g);

    // Labels
    const seen = new Set();
    const label = (name, c, cls) => {
      const text = SHORT[name] || name;
      if (!text || seen.has(text + Math.round(c[0] / 50))) return;
      seen.add(text + Math.round(c[0] / 50));
      const t = el('text', { x: c[0].toFixed(1), y: c[1].toFixed(1), class: 'lbl ' + cls + (KEY.has(name) ? ' lbl-key' : '') }, this.gLabels);
      t.textContent = text;
    };
    for (const a of CAMPUS.areas) if (a.name && a.kind !== 'construction') label(a.name, a.c, MINOR.has(a.name) ? 'lbl-minor' : 'lbl-area');
    for (const bl of CAMPUS.buildings) if (bl.name) label(bl.name, bl.c, MINOR.has(bl.name) ? 'lbl-minor' : 'lbl-bld');
  }

  // ─── View ───
  _resize(first) {
    const w = this.c.clientWidth || 360;
    const h = this.c.clientHeight || 640;
    const old = this.size;
    this.size = { w, h };
    this.svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    if (first || !old) this.fit(CAMPUS.boundary);
    else {
      this.v.tx += (w - old.w) / 2;
      this.v.ty += (h - old.h) / 2;
      this._apply();
    }
  }

  fit(points, pad = 24, inset = {}) {
    const b = bbox(points);
    const { w, h } = this.size;
    const L = pad + (inset.l || 0);
    const R = pad + (inset.r || 0);
    const T = pad + (inset.t || 0);
    const B = pad + (inset.b || 0);
    const s = Math.min((w - L - R) / Math.max(b.w, 1), (h - T - B) / Math.max(b.h, 1));
    this.fitScale = Math.min(s, 6);
    this.v.s = this.fitScale;
    this.v.tx = L + (w - L - R) / 2 - ((b.x0 + b.x1) / 2) * this.v.s;
    this.v.ty = T + (h - T - B) / 2 - ((b.y0 + b.y1) / 2) * this.v.s;
    this._apply();
  }

  centerOn(xy, s) {
    const { w, h } = this.size;
    if (s) this.v.s = s;
    this.v.tx = w / 2 - xy[0] * this.v.s;
    this.v.ty = h / 2 - xy[1] * this.v.s;
    this._apply();
  }

  _zoomAt(px, py, factor) {
    const sMin = (this.fitScale || 0.3) * 0.6;
    const s2 = Math.max(sMin, Math.min(9, this.v.s * factor));
    const f = s2 / this.v.s;
    this.v.tx = px - (px - this.v.tx) * f;
    this.v.ty = py - (py - this.v.ty) * f;
    this.v.s = s2;
    this._apply();
  }

  _apply() {
    const { s, tx, ty } = this.v;
    this.world.setAttribute('transform', `translate(${tx.toFixed(2)} ${ty.toFixed(2)}) scale(${s.toFixed(5)})`);
    if (s !== this._lastS) {
      this._lastS = s;
      const inv = 1 / s;
      this.gLabels.setAttribute('font-size', (12 * inv).toFixed(3));
      this.gLabels.style.strokeWidth = (3.5 * inv).toFixed(3);
      this.patOob.setAttribute('patternTransform', `scale(${inv.toFixed(4)})`);
      this.patOlive.setAttribute('patternTransform', `scale(${inv.toFixed(4)})`);
      this.svg.classList.toggle('z-far', s < 0.75);
      this.svg.classList.toggle('z-near', s >= 1.6);
      this.svg.classList.toggle('z-close', s >= 2.6);
      for (const [n, x, y] of this.scaled) n.setAttribute('transform', `translate(${x.toFixed(1)} ${y.toFixed(1)}) scale(${inv.toFixed(4)})`);
      if (this.dirNodes) {
        for (const c of this.dirNodes) {
          if (!c.isConnected) this.dirNodes.delete(c);
          else c.setAttribute('transform', this._dirTransform(c._dir));
        }
      }
    }
  }

  toWorld(px, py) { return [(px - this.v.tx) / this.v.s, (py - this.v.ty) / this.v.s]; }

  onTap(cb) { this.tapCbs.add(cb); return () => this.tapCbs.delete(cb); }

  _bindGestures() {
    const pts = new Map();
    let start = null;
    let last = null;
    let pinch = null;
    const svg = this.svg;
    const local = (e) => {
      const r = svg.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top];
    };
    svg.addEventListener('pointerdown', (e) => {
      svg.setPointerCapture(e.pointerId);
      pts.set(e.pointerId, local(e));
      if (pts.size === 1) {
        start = { p: local(e), t: performance.now(), moved: false };
        last = local(e);
        if (this.drawMode) {
          this._stroke = [this.toWorld(...last)];
          this._strokePx = last;
          this._drawLive();
        }
      } else if (pts.size === 2) {
        const [a, b] = [...pts.values()];
        pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), m: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] };
        if (start) start.moved = true;
        if (this._stroke) { this._stroke = null; this._drawLive(); }
      }
    });
    svg.addEventListener('pointermove', (e) => {
      if (!pts.has(e.pointerId)) return;
      const p = local(e);
      pts.set(e.pointerId, p);
      if (pts.size === 2 && pinch) {
        const [a, b] = [...pts.values()];
        const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
        const m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        this.v.tx += m[0] - pinch.m[0];
        this.v.ty += m[1] - pinch.m[1];
        this._zoomAt(m[0], m[1], d / pinch.d);
        pinch = { d, m };
      } else if (pts.size === 1 && this.drawMode && this._stroke) {
        if (Math.hypot(p[0] - this._strokePx[0], p[1] - this._strokePx[1]) > 3) {
          this._stroke.push(this.toWorld(...p));
          this._strokePx = p;
          this._drawLive();
        }
        last = p;
      } else if (pts.size === 1 && last) {
        if (start && Math.hypot(p[0] - start.p[0], p[1] - start.p[1]) > 7) start.moved = true;
        if (start?.moved) {
          this.v.tx += p[0] - last[0];
          this.v.ty += p[1] - last[1];
          this._apply();
          this.c.dispatchEvent(new CustomEvent('mappan'));
        }
        last = p;
      }
    });
    const end = (e) => {
      if (!pts.has(e.pointerId)) return;
      pts.delete(e.pointerId);
      if (pts.size < 2) pinch = null;
      if (pts.size === 1) last = [...pts.values()][0];
      if (pts.size === 0 && this._stroke) {
        const stroke = this._stroke;
        this._stroke = null;
        if (stroke.length >= 4) this.onStroke?.(stroke);
        this._drawLive();
        start = null;
        last = null;
        return;
      }
      if (pts.size === 0) {
        if (start && !start.moved && performance.now() - start.t < 450 && e.type === 'pointerup' && !this.drawMode) {
          const now = performance.now();
          if (this._lastTap && now - this._lastTap.t < 300 && Math.hypot(start.p[0] - this._lastTap.p[0], start.p[1] - this._lastTap.p[1]) < 30) {
            this._zoomAt(start.p[0], start.p[1], 2);
            this._lastTap = null;
          } else {
            this._lastTap = { t: now, p: start.p };
            const w = this.toWorld(...start.p);
            this.tapCbs.forEach((cb) => cb(w));
          }
        }
        start = null;
        last = null;
      }
    };
    svg.addEventListener('pointerup', end);
    svg.addEventListener('pointercancel', end);
    svg.addEventListener('wheel', (e) => {
      e.preventDefault();
      const p = local(e);
      this._zoomAt(p[0], p[1], Math.exp(-e.deltaY * 0.0015));
    }, { passive: false });
  }

  // Draw mode: one finger draws a shape, two fingers pan and zoom.
  setDrawMode(on, onStroke) {
    this.drawMode = on;
    this.onStroke = onStroke;
    this.svg.classList.toggle('drawing', on);
    if (!this.gDraw) this.gDraw = el('g', { class: 'm-draw' }, this.world);
  }

  _drawLive() {
    if (!this.gDraw) return;
    this.gDraw.replaceChildren();
    if (this._stroke && this._stroke.length > 1) el('path', { d: linePath(this._stroke), class: 'draw-live' }, this.gDraw);
  }

  // Keyboard: arrows pan, + and - zoom, Enter walks to the centre (test location only).
  enableKeyboard(onEnter) {
    this.svg.setAttribute('tabindex', '0');
    this.svg.setAttribute('aria-label', 'Campus map. Arrow keys move the map, plus and minus zoom.');
    this.svg.addEventListener('keydown', (e) => {
      const { w, h } = this.size;
      const step = 60;
      if (e.key === 'ArrowLeft') this.v.tx += step;
      else if (e.key === 'ArrowRight') this.v.tx -= step;
      else if (e.key === 'ArrowUp') this.v.ty += step;
      else if (e.key === 'ArrowDown') this.v.ty -= step;
      else if (e.key === '+' || e.key === '=') return this._zoomAt(w / 2, h / 2, 1.4), e.preventDefault();
      else if (e.key === '-' || e.key === '_') return this._zoomAt(w / 2, h / 2, 1 / 1.4), e.preventDefault();
      else if (e.key === 'Enter' && onEnter) return onEnter(this.toWorld(w / 2, h / 2)), e.preventDefault();
      else return;
      e.preventDefault();
      this._apply();
    });
  }

  _scaledGroup(parent, xy, cls) {
    const g = el('g', { class: cls }, parent);
    this.scaled.push([g, xy[0], xy[1]]);
    const inv = 1 / this.v.s;
    g.setAttribute('transform', `translate(${xy[0].toFixed(1)} ${xy[1].toFixed(1)}) scale(${inv.toFixed(4)})`);
    return g;
  }

  _clearScaled(parent) {
    this.scaled = this.scaled.filter(([n]) => n.parentNode !== parent);
    parent.replaceChildren();
  }

  // ─── Dynamic layers ───
  // area: { ring, zone: { c, r, next } | null }. Everything outside the
  // play area or outside the zone circle is hatched.
  setArea(area, { showNext = true, hatch = true } = {}) {
    const z = area?.zone;
    const key = String(hatch) + (area
      ? area.ring.length + ':' + area.ring[0].join(',') + (z ? `:${z.c.join(',')}:${z.r.toFixed(1)}:${showNext && z.next ? z.next : ''}` : '')
      : 'none');
    if (key === this._areaKey) return;
    this._areaKey = key;
    this.gOverlay.replaceChildren();
    if (!area) return;
    const b = CAMPUS.box;
    const big = { x: b.x0 - 3000, y: b.y0 - 3000, w: b.x1 - b.x0 + 6000, h: b.y1 - b.y0 + 6000 };
    // Outside = red: hatched in the game, a soft red tint on the home screen.
    const fillCls = hatch === 'soft' ? 'oob-soft' : 'oob-fill';
    if (!z) {
      const outer = `M${big.x} ${big.y}h${big.w}v${big.h}h${-big.w}Z`;
      if (hatch) el('path', { d: outer + ringPath(area.ring), class: fillCls, 'fill-rule': 'evenodd' }, this.gOverlay);
      el('path', { d: ringPath(area.ring), class: 'area-line' }, this.gOverlay);
      return;
    }
    // Hatch everything except (play area ∩ zone circle), using a mask.
    const id = (this._maskId ||= 'zm' + Math.random().toString(36).slice(2, 8));
    const defs = el('defs', {}, this.gOverlay);
    const clip = el('clipPath', { id: id + 'c' }, defs);
    el('circle', { cx: z.c[0], cy: z.c[1], r: z.r }, clip);
    const mask = el('mask', { id: id + 'm', maskUnits: 'userSpaceOnUse', x: big.x, y: big.y, width: big.w, height: big.h }, defs);
    el('rect', { x: big.x, y: big.y, width: big.w, height: big.h, fill: '#fff' }, mask);
    el('path', { d: ringPath(area.ring), fill: '#000', 'clip-path': `url(#${id}c)` }, mask);
    if (hatch) el('rect', { x: big.x, y: big.y, width: big.w, height: big.h, class: fillCls, mask: `url(#${id}m)` }, this.gOverlay);
    el('path', { d: ringPath(area.ring), class: 'area-line area-base' }, this.gOverlay);
    el('circle', { cx: z.c[0], cy: z.c[1], r: z.r, class: 'zone-line' + (z.closing ? ' closing' : '') }, this.gOverlay);
    if (showNext && z.next) el('circle', { cx: z.c[0], cy: z.c[1], r: z.next, class: 'zone-next' }, this.gOverlay);
  }

  // Exact ping spots. items: [{ id, xy, label, fresh, dir }]. Fresh spots pulse;
  // older ones stay as faded "last seen" marks until the next ping. dir (degrees
  // from north) draws a chevron showing which way that hider is moving now.
  // reset: a new ping, so start over. Otherwise only the spots that changed are
  // redrawn, so a hider's report arriving late doesn't restart everyone's ripples.
  setPings(items, animate, reset = true) {
    if (reset || !this._pingG) {
      this._clearScaled(this.gPings);
      this._pingG = new Map();
    }
    const seen = new Set();
    for (const it of items) {
      const id = it.id ?? it.label;
      seen.add(id);
      const key = `${Math.round(it.xy[0])},${Math.round(it.xy[1])}|${it.label}|${!!it.fresh}`;
      const cur = this._pingG.get(id);
      if (cur && cur.key === key) continue;
      if (cur) this._removeScaled(cur.g);
      const g = this._scaledGroup(this.gPings, it.xy, 'ping' + (it.fresh ? ' ping-fresh' : ' ping-old') + (animate ? ' ping-in' : ''));
      if (it.fresh) for (let i = 0; i < 3; i++) el('circle', { r: 22, class: 'ripple', style: `animation-delay:${0.2 + i * 0.5}s` }, g);
      el('circle', { r: 13, class: 'ctrl', pathLength: 100 }, g);
      el('circle', { r: 4.5, class: 'ctrl-dot' }, g);
      if (it.label) {
        const l = el('text', { x: 18, y: 5, class: 'ctrl-l' }, g);
        l.textContent = it.label;
      }
      this._pingG.set(id, { g, key });
    }
    for (const [id, cur] of this._pingG) {
      if (!seen.has(id)) { this._removeScaled(cur.g); this._pingG.delete(id); }
    }
    this.setPingDirs(items);
  }

  _removeScaled(g) {
    g.remove();
    this.scaled = this.scaled.filter(([n]) => n !== g);
  }

  // Update only the direction arrows, so the ripples keep playing instead of restarting.
  // The arrow (a navigation pointer) grows and shrinks with the map when you zoom,
  // while the dot and the ripple stay the same size on screen.
  setPingDirs(items) {
    for (const it of items) {
      const g = this._pingG?.get(it.id ?? it.label)?.g;
      if (!g) continue;
      let c = g.querySelector('.ping-dir');
      if (it.dir == null) { c?.remove(); continue; }
      if (!c) {
        c = el('g', { class: 'ping-dir' });
        g.insertBefore(c, g.querySelector('.ctrl'));
        el('path', { d: 'M0 -27 L13 0 L0 -6 L-13 0 Z', class: 'nav' }, c);
        (this.dirNodes ||= new Set()).add(c);
      }
      c._dir = it.dir;
      c.setAttribute('transform', this._dirTransform(it.dir));
    }
  }

  // Arrow size: normal at the game's starting zoom, smaller as you zoom out, a bit bigger zoomed in.
  _dirK() { return Math.max(0.3, Math.min(1.6, this.v.s / 1.1)); } // 1 at the game's normal zoom
  _dirTransform(dir) { return `rotate(${Math.round(dir)}) translate(0 -17) scale(${this._dirK().toFixed(3)})`; }

  // Everyone's routes after the game: [{ pts: [[x, y]], color, label }]. Lines keep the same
  // thickness at any zoom; names sit at where each player ended up.
  setRoutes(list) {
    if (!this.gRoutes) {
      this.gRoutes = el('g', { class: 'm-routes' });
      this.world.insertBefore(this.gRoutes, this.gLabels);
    }
    this.gRoutes.replaceChildren();
    this._clearScaled(this.gMarkers);
    for (const r of list) {
      if (r.pts.length < 2) continue;
      el('path', { d: linePath(r.pts), class: 'route-glow', style: `stroke:${r.color}` }, this.gRoutes);
      el('path', { d: linePath(r.pts), class: 'route-line', style: `stroke:${r.color}` }, this.gRoutes);
      const g = this._scaledGroup(this.gMarkers, r.pts[r.pts.length - 1], 'route-end');
      el('circle', { r: 6, style: `fill:${r.color}` }, g);
      if (r.label) { const t = el('text', { x: 10, y: 4.5, class: 'route-l' }, g); t.textContent = r.label; }
    }
  }

  // Hiders' view at a ping: the seekers glow red for a moment, then vanish.
  flashHunters(list, ms = 2000) {
    clearTimeout(this._flashT);
    this._clearScaled(this.gFlash);
    for (const h of list) {
      const g = this._scaledGroup(this.gFlash, h.xy, 'hunter-flash');
      // A glowing red circle, about as big as the old triangle was.
      el('circle', { r: 30, class: 'hf-glow' }, g);
      el('circle', { r: 12, class: 'hf-mark' }, g);
      el('circle', { r: 5, cx: -3, cy: -3, class: 'hf-core' }, g);
      if (h.label) {
        const t = el('text', { x: 19, y: 5, class: 'hf-l' }, g);
        t.textContent = h.label;
      }
    }
    this._flashT = setTimeout(() => this._clearScaled(this.gFlash), ms);
  }

  // list: [{ id, xy, kind: 'me' | 'mate' | 'seeker' | 'spotted' | 'target', label, acc }]
  setMarkers(list) {
    this._clearScaled(this.gMarkers);
    this.accNodes = [];
    for (const m of list) {
      if (m.kind === 'me' && m.acc) {
        const c = el('circle', { cx: m.xy[0], cy: m.xy[1], r: Math.max(m.acc, 3), class: 'acc' }, this.gMarkers);
        this.accNodes.push([c, Math.max(m.acc, 3)]);
      }
      const g = this._scaledGroup(this.gMarkers, m.xy, 'mk mk-' + m.kind);
      if (m.kind === 'me') { el('circle', { r: 9, class: 'mk-halo' }, g); el('circle', { r: 6.5, class: 'mk-dot' }, g); }
      else if (m.kind === 'seeker') { el('circle', { r: 15, class: 'mk-aura' }, g); el('circle', { r: 7, class: 'mk-dot' }, g); el('circle', { r: 2.8, cx: -1.8, cy: -1.8, class: 'mk-core' }, g); }
      else if (m.kind === 'spotted') { el('circle', { r: 11, class: 'mk-ring' }, g); el('circle', { r: 4, class: 'mk-dot' }, g); }
      else if (m.kind === 'target') { el('path', { d: 'M-6 -6L6 6M6 -6L-6 6', class: 'mk-x' }, g); }
      else el('circle', { r: 5, class: 'mk-dot' }, g);
      if (m.label) {
        const t = el('text', { x: 12, y: 4, class: 'mk-l' }, g);
        t.textContent = m.label;
      }
    }
  }
}
