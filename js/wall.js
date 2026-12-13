// The public review wall. Shows stars and words, never names.
import { fetchWall, summarize } from './review.js';
import { MADE_BY } from './config.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Same rule as the game: dark unless the player picked day.
document.documentElement.dataset.theme = localStorage.getItem('snuhs-theme') === 'day' ? 'day' : 'night';
$('#made').textContent = `Made by ${MADE_BY}`;

let all = [];
let filter = 'all';

const stars = (n, cls = '') => `<span class="${cls}" role="img" aria-label="${n} out of 5 stars"><span aria-hidden="true">${'★'.repeat(n)}</span><span class="dim" aria-hidden="true">${'★'.repeat(5 - n)}</span></span>`;
const day = (t) => new Date(t).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

function renderSummary() {
  const { n, avg, dist } = summarize(all);
  const sum = $('#sum');
  if (!n) { sum.hidden = true; return; }
  const max = Math.max(...dist);
  sum.innerHTML = `
    <p class="ws-avg"><span class="ws-num">${avg.toFixed(1)}</span>${stars(Math.round(avg), 'ws-stars')}</p>
    <p class="ws-n">from ${n} ${n === 1 ? 'review' : 'reviews'}${all.length >= 300 ? ' (the latest 300)' : ''}</p>
    <ul class="ws-dist">${[5, 4, 3, 2, 1].map((s) => {
      const c = dist[s - 1];
      return `<li><span class="ws-k">${s}★</span><span class="ws-track"><span class="ws-bar" style="width:${max ? (c / max) * 100 : 0}%"></span></span><span class="ws-c">${c}</span><span class="sr">${s} stars: ${c} ${c === 1 ? 'review' : 'reviews'}</span></li>`;
    }).join('')}</ul>`;
}

function renderList() {
  const list = all.filter((r) => filter === 'all' || (filter === 'loved' ? r.s >= 4 : r.s <= 2));
  const box = $('#list');
  if (!all.length) {
    box.innerHTML = '<div class="wall-empty"><p>No reviews yet.</p><p>Play a game, then rate it on the results screen. Yours will be the first one here.</p><a class="btn primary big" href="./">Play the game</a></div>';
    return;
  }
  if (!list.length) {
    box.innerHTML = `<p class="wall-msg">${filter === 'brutal' ? 'No brutal reviews yet. Give it time.' : 'No 4 or 5 star reviews yet.'}</p>`;
    return;
  }
  box.innerHTML = list.map((r) => `
    <article class="rv${r.s <= 2 ? ' low' : ''}">
      <div class="rv-top">${stars(r.s, 'rv-stars')}<time datetime="${new Date(r.t).toISOString()}">${day(r.t)}</time></div>
      ${r.x ? `<p class="rv-x">${esc(r.x)}</p>` : '<p class="rv-x none">No words, just stars.</p>'}
    </article>`).join('');
}

$('#filter').addEventListener('click', (e) => {
  const b = e.target.closest('[data-f]');
  if (!b) return;
  filter = b.dataset.f;
  document.querySelectorAll('#filter [data-f]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  renderList();
});

(async () => {
  try {
    all = await fetchWall(300);
  } catch {
    $('#list').innerHTML = '<p class="wall-msg">Couldn’t load the reviews. Check your connection and reload.</p>';
    return;
  }
  $('#filter').hidden = !all.length;
  renderSummary();
  renderList();
})();
