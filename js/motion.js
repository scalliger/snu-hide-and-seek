// The motion layer. It only watches the page and adds animation classes;
// it never touches game state, so the game works exactly the same without it.
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const app = document.getElementById('app');
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ─── Words that land one by one ───
function words(el, { stagger = 65, delay = 0, grad = () => false } = {}) {
  if (!el || reduce) return;
  const key = el.textContent;
  if (el._nlWords === key) return;
  let i = 0;
  const parts = el.innerHTML.split(/(<br\s*\/?>)/i);
  el.innerHTML = parts.map((p) => (/^<br/i.test(p) ? p : p.split(/(\s+)/).map((w) => {
    if (!w || /^\s+$/.test(w)) return w;
    const n = i++;
    return `<span class="nl-w${grad(w, n) ? ' nl-grad' : ''}" style="--d:${delay + n * stagger}ms">${w}</span>`;
  }).join(''))).join('');
  el._nlWords = el.textContent;
}

// ─── A knob that slides under the chosen option ───
const GROUPS = [['.mode-pick', '[aria-checked="true"]'], ['.seg', '[aria-pressed="true"]']];
// Settings re-render as fresh elements, so remember where each knob was and slide from there
const lastKnob = new Map();
const keyOf = (group) => {
  if (group.classList.contains('mode-pick')) return 'mode-pick';
  const b = group.querySelector('button');
  return `seg:${b?.dataset.k || b?.dataset.act || group.getAttribute('aria-label') || ''}`;
};
function placeKnob(group, sel) {
  let k = group.querySelector(':scope > .nl-knob');
  const key = keyOf(group);
  const fresh = !k;
  if (!k) {
    k = document.createElement('span');
    k.className = 'nl-knob';
    k.setAttribute('aria-hidden', 'true');
    group.prepend(k);
  }
  const on = group.querySelector(`:scope > ${sel}`);
  if (!on || !on.offsetWidth) { k.style.opacity = '0'; return; }
  const pos = { w: on.offsetWidth, h: on.offsetHeight, x: on.offsetLeft, y: on.offsetTop };
  const set = (q) => { k.style.width = q.w + 'px'; k.style.height = q.h + 'px'; k.style.transform = `translate(${q.x}px, ${q.y}px)`; };
  const prev = lastKnob.get(key);
  k.style.opacity = '1';
  if (fresh && prev && !reduce && (prev.x !== pos.x || prev.w !== pos.w)) {
    set(prev);
    void k.offsetWidth;
    group.classList.add('nl-ready');
    set(pos);
  } else {
    set(pos);
    if (!group.classList.contains('nl-ready')) requestAnimationFrame(() => requestAnimationFrame(() => group.classList.add('nl-ready')));
  }
  lastKnob.set(key, pos);
}
function knobs(root = document) {
  for (const [g, sel] of GROUPS) root.querySelectorAll(g).forEach((el) => placeKnob(el, sel));
}
addEventListener('resize', () => knobs());

// ─── Press ripple ───
document.addEventListener('pointerdown', (e) => {
  if (reduce) return;
  const b = e.target.closest('.btn, .chip, .fab, .mode-pick button');
  if (!b || b.disabled) return;
  const r = b.getBoundingClientRect();
  const d = Math.max(r.width, r.height) * 2.4;
  const s = document.createElement('span');
  s.className = 'nl-ripple';
  s.style.cssText = `width:${d}px;height:${d}px;left:${e.clientX - r.left - d / 2}px;top:${e.clientY - r.top - d / 2}px`;
  b.appendChild(s);
  setTimeout(() => s.remove(), 700);
}, { passive: true });

// ─── Numbers that roll when they change (timers) ───
const lastShown = {};
function roll(el, key) {
  const txt = el.textContent;
  if (el._nlShown === txt) return;
  const prev = lastShown[key] || '';
  el._nlShown = txt;
  lastShown[key] = txt;
  if (reduce) return;
  el.innerHTML = [...txt].map((c, i) => `<span class="nl-d${prev && prev.length === txt.length && prev[i] !== c ? ' nl-roll' : ''}">${esc(c)}</span>`).join('');
  el._nlShown = el.textContent;
}

// ─── Letters of the game code drop in ───
function dropCode(el) {
  const txt = el.textContent.trim();
  if (!txt || el._nlCode === txt || reduce) return;
  el.innerHTML = [...txt].map((c, i) => `<span class="nl-ch" style="animation-delay:${120 + i * 70}ms">${esc(c)}</span>`).join('');
  el._nlCode = el.textContent;
}

// ─── Stagger a list of blocks into view ───
function enter(list, start = 0) {
  if (reduce) return;
  [...list].filter(Boolean).forEach((el, i) => { el.style.setProperty('--i', start + i); el.classList.add('nl-in'); });
}

// New rows in a list (players joining, distances arriving) slide in; old ones stay still
const seenRows = new WeakMap();
function rows(list) {
  if (!list || reduce) return;
  let seen = seenRows.get(list);
  const first = !seen;
  if (!seen) { seen = new Set(); seenRows.set(list, seen); }
  let n = 0;
  list.querySelectorAll('li').forEach((li) => {
    const k = (li.querySelector('.pname')?.textContent || li.textContent).trim().slice(0, 40);
    if (!seen.has(k)) {
      seen.add(k);
      li.style.setProperty('--i', first ? n++ : 0);
      li.classList.add('nl-row');
    }
  });
}

// ─── Per screen ───
function onScreen(main) {
  if (!main || main._nlDone) return;
  main._nlDone = true;
  if (main.classList.contains('home')) {
    words(main.querySelector('.titleblock h1'), { stagger: 110, delay: 80, grad: (w) => /seek/i.test(w) });
    words(main.querySelector('#lede'), { stagger: 22, delay: 300 });
    enter([main.querySelector('.tb-sub')], 4);
    enter(main.querySelectorAll('.home-panel > :not(.lede)'), 5);
  } else if (main.classList.contains('lobby')) {
    enter([main.querySelector('.lobby-head'), main.querySelector('.lobby-map'), ...main.querySelectorAll('.block')]);
  } else if (main.classList.contains('end')) {
    words(main.querySelector('.end-head h1'), { stagger: 120, delay: 60, grad: (w, i) => i === 0 });
    enter([...main.querySelectorAll('.end-head p'), ...main.querySelectorAll('.block, .route-block, #review')], 3);
  }
  requestAnimationFrame(() => knobs(main));
}

// Sheets (players, chat) slide up when they open; later refreshes of their content stay still
function sheetOpened(sh) {
  sh._nlOpenAt = performance.now();
  sh.classList.remove('nl-opening'); void sh.offsetWidth; sh.classList.add('nl-opening');
  const card = sh.querySelector(':scope > .sheet-card');
  if (card) { card.classList.remove('nl-open'); void card.offsetWidth; card.classList.add('nl-open'); }
}

let ledeText = '';
const mo = new MutationObserver((muts) => {
  let knobDirty = false;
  for (const m of muts) {
    const t = m.target.nodeType === 1 ? m.target : m.target.parentElement;
    if (!t) continue;
    if (m.type === 'childList' && t === app) onScreen(app.querySelector(':scope > main'));
    if (m.type === 'attributes') {
      if (m.attributeName === 'hidden') { if (t.classList.contains('sheet') && !t.hidden && !reduce) sheetOpened(t); continue; }
      if (t.closest('.mode-pick, .seg')) knobDirty = true;
      continue;
    }
    if (m.type === 'childList' && t.classList?.contains('sheet') && !t.hidden && performance.now() - (t._nlOpenAt || 0) < 120) {
      t.querySelector(':scope > .sheet-card')?.classList.add('nl-open');
    }
    if (t.closest?.('.mode-pick, .seg') || t.querySelector?.('.mode-pick, .seg')) knobDirty = true;
    const lede = t.closest?.('#lede');
    if (lede && lede.textContent !== ledeText && lede._nlWords !== lede.textContent) { ledeText = lede.textContent; words(lede, { stagger: 18 }); }
    const cb = t.closest?.('#createbtn');
    if (cb && cb._nlTxt !== cb.textContent) { cb._nlTxt = cb.textContent; cb.classList.remove('nl-swap'); void cb.offsetWidth; cb.classList.add('nl-swap'); }
    const tm = t.closest?.('.hud-timer, .cover-timer');
    if (tm) roll(tm, tm.classList.contains('hud-timer') ? 'hud' : 'cover');
    else t.querySelectorAll?.('.hud-timer, .cover-timer').forEach((el) => roll(el, el.classList.contains('hud-timer') ? 'hud' : 'cover'));
    const code = t.closest?.('.code') || t.querySelector?.('#lcode');
    if (code) dropCode(code);
    const list = t.closest?.('.plist, .kmlist, #plist, #kmlist') || t.querySelector?.('.plist, .kmlist');
    if (list) rows(list.matches('ul, ol') ? list : list.querySelector('ul, ol') || list);
  }
  if (knobDirty) requestAnimationFrame(() => knobs());
});
mo.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['aria-checked', 'aria-pressed', 'hidden'] });
onScreen(app.querySelector(':scope > main'));
