// Window manager: windows, dock, clip, menus, dialogs. SPDX-License-Identifier: MIT
'use strict';
const $ = s => document.querySelector(s), desk = $('#desk');

// h('div', {class: 'x', onclick: f}, child, 'text')
function h(tag, props, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k in e && k !== 'list' && typeof v !== 'string') e[k] = v;
    else e.setAttribute(k === 'class' ? 'class' : k, v === true ? '' : v);
  }
  e.append(...kids.flat().filter(k => k !== null && k !== undefined && k !== false));
  return e;
}

/* ---------- icons: 48x48 drawings ---------- */
const box = (x, y, w, hh, f, extra = '') => `<rect x="${x}" y="${y}" width="${w}" height="${hh}" fill="${f}" ${extra}/>`;
const ICON = {
  puppy: `<path d="M10 11q-9 2-6 18l6 3 4-14zM38 11q9 2 6 18l-6 3-4-14z" fill="#734c2a" stroke="#2a1a0c"/><path d="M24 8c11 0 15 8 15 17s-6 17-15 17S9 34 9 25 13 8 24 8z" fill="#d9a566" stroke="#2a1a0c"/><path d="M24 9c-3 4-4 11-3 17h6c1-6 0-13-3-17z" fill="#f3dcb8"/><ellipse cx="24" cy="32" rx="9" ry="7" fill="#f3dcb8"/><circle cx="16.500" cy="23" r="2.600"/><circle cx="31.500" cy="23" r="2.600"/><circle cx="17.300" cy="22.200" r=".8" fill="#fff"/><circle cx="32.300" cy="22.200" r=".8" fill="#fff"/><path d="M19.500 28h9l-4.500 4z" stroke="#000" stroke-linejoin="round"/><path d="M24 32v3m-5-1q2.500 4 5 1 2.500 3 5-1" fill="none" stroke="#2a1a0c" stroke-width="1.300"/><path d="M22 36h4v3q-2 3-4 0z" fill="#e2717c" stroke="#8a2c3a" stroke-width=".7"/>`,
  term: box(4, 6, 40, 30, '#9c989c', 'stroke="#111"') + box(8, 10, 32, 22, '#101014', 'stroke="#555"') + `<path d="M12 15l5 4-5 4" fill="none" stroke="#5fe39a" stroke-width="2.200"/><path d="M19 25h8" stroke="#5fe39a" stroke-width="2.200"/>` + box(17, 36, 14, 4, '#77737a', 'stroke="#111"') + box(12, 40, 24, 3, '#bab6ba', 'stroke="#111"'),
  files: `<path d="M5 12h14l4 5h20v24H5z" fill="#b98d2f" stroke="#3a2a06"/><path d="M5 41l5-19h36l-4 19z" fill="#f0cd6a" stroke="#3a2a06"/><path d="M11 24h32" stroke="#fff3c4"/>`,
  edit: `<path d="M9 5h22l8 8v30H9z" fill="#fff" stroke="#222"/><path d="M31 5v8h8" fill="#cfcbd3" stroke="#222"/><path d="M14 17h19M14 22h19M14 27h13M14 32h9" stroke="#8a8694"/><path d="M41 20l4 4-16 16-6 2 2-6z" fill="#e8b43a" stroke="#4a3405"/><path d="M41 20l4 4-2 2-4-4z" fill="#d86a6a" stroke="#4a3405"/>`,
  mon: box(4, 7, 40, 32, '#9c989c', 'stroke="#111"') + box(8, 11, 32, 24, '#0c1410', 'stroke="#555"') + `<path d="M8 19h32M8 27h32M16 11v24M24 11v24M32 11v24" stroke="#1d3a2a"/><path d="M8 30l5-2 4 3 5-13 5 9 4-4 4 6 5-10" fill="none" stroke="#5fe39a" stroke-width="2"/>`,
  prefs: `<path d="M29 5a11 11 0 0 0-9 15L6 34a5 5 0 0 0 8 8l14-14a11 11 0 0 0 15-13l-6 6-6-2-2-6 6-6a11 11 0 0 0-6-2z" fill="#cfd3dc" stroke="#222"/><circle cx="10" cy="38" r="2" fill="#555"/>`,
  lights: `<path d="M24 4c8 0 13 6 13 13 0 6-4 8-6 14H17c-2-6-6-8-6-14C11 10 16 4 24 4z" fill="#ffe37a" stroke="#5a4300"/><path d="M19 9c-3 2-4 5-4 8" stroke="#fffbe0" stroke-width="2.500" fill="none"/>` + box(17, 32, 14, 9, '#8d898d', 'stroke="#222"') + `<path d="M17 35h14M17 38h14" stroke="#444"/>` + box(21, 41, 6, 3, '#333'),
  apps: box(5, 5, 17, 17, '#6c8fe0', 'stroke="#111"') + box(26, 5, 17, 17, '#e8b43a', 'stroke="#111"') + box(5, 26, 17, 17, '#6cc36c', 'stroke="#111"') + box(26, 26, 17, 17, '#d86a6a', 'stroke="#111"') + `<path d="M6 6h15M27 6h15M6 27h15M27 27h15" stroke="#fff" opacity=".6"/>`,
  prog: `<path d="M24 4l18 9v21l-18 10L6 34V13z" fill="#b9b5c6" stroke="#222"/><path d="M6 13l18 10 18-10M24 23v21" fill="none" stroke="#222"/><path d="M24 23L6 13v21l18 10z" fill="#8a86a0" stroke="#222"/><path d="M15 9l18 10v7l-4-2v-4L11 11z" fill="#e8b43a" stroke="#4a3405"/>`,
  doom: `<rect x="4" y="4" width="40" height="40" rx="4" fill="#3a0d0a" stroke="#111"/><path d="M10 12l7 6h14l7-6-2 14-4 5v6l-3-2-2 4-3-3-3 3-2-4-3 2v-6l-4-5z" fill="#c8501e" stroke="#111"/><path d="M15 23l6 3-5 2zM33 23l-6 3 5 2z" fill="#ffd75f"/>`,
  help: `<circle cx="24" cy="24" r="19" fill="#4f6db3" stroke="#111"/><path d="M17 18q1-7 8-7 7 1 7 7 0 4-4 6-3 2-3 6" fill="none" stroke="#fff" stroke-width="4"/><circle cx="25" cy="36" r="2.700" fill="#fff"/>`,
  dir: `<path d="M4 11h15l4 6h21v24H4z" fill="#f0cd6a" stroke="#3a2a06" stroke-width="3"/>`,
  file: `<path d="M9 4h21l9 9v31H9z" fill="#fff" stroke="#222" stroke-width="3"/>`,
};
const icon = (n, cls = 'ic') => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 48 48'); s.setAttribute('class', cls); s.setAttribute('aria-hidden', 'true'); s.innerHTML = ICON[n] || ICON.prog; return s; };
const glyph = d => { const s = icon('x', ''); s.setAttribute('viewBox', '0 0 10 10'); s.innerHTML = `<path d="${d}" stroke="#000" stroke-width="1.600" fill="none"/>`; return s; };

/* ---------- windows ---------- */
const wins = [];
let zTop = 10, ws = 0, prefs = { bg: 0, ws: ['Main', 'Work', 'Play', 'Misc'] };
const area = () => ({ w: desk.clientWidth, h: desk.clientHeight, dock: $('#dock')?.offsetWidth || 64 });

function drag(e, move, done) {
  e.preventDefault();
  const x0 = e.clientX, y0 = e.clientY, t = e.target;
  t.setPointerCapture?.(e.pointerId);
  const mv = ev => move(ev.clientX - x0, ev.clientY - y0);
  const up = () => { t.removeEventListener('pointermove', mv); t.removeEventListener('pointerup', up); t.removeEventListener('pointercancel', up); done?.(); };
  t.addEventListener('pointermove', mv); t.addEventListener('pointerup', up); t.addEventListener('pointercancel', up);
}

class Win {
  constructor({ title, icon: ic = 'prog', w = 480, h: hh = 340, body, app, fixed, onclose }) {
    const a = area(), n = wins.length % 8, small = a.w <= 700;   // phones: stay clear of the dock and below the clip
    w = Math.min(w, a.w - a.dock - 2); hh = Math.min(hh, a.h - (small ? a.dock + 4 : 30));
    Object.assign(this, { app, ic, onclose, ws });
    const btn = (label, d, f) => h('button', { type: 'button', 'aria-label': label, title: label, onclick: f, onpointerdown: e => e.stopPropagation() }, glyph(d));
    this.b = h('b', {}, title);
    this.bar = h('div', { class: 'bar' }, btn('Miniaturize', 'M1.500 1.500h7v7h-7zM1.500 3h7', () => this.mini()), this.b, btn('Close', 'M1 1l8 8M9 1l-8 8', () => this.close()));
    this.body = h('div', { class: 'body' }, body);
    const grip = l => h('i', { onpointerdown: e => this.resize(e, l) });
    this.el = h('section', { class: 'win' + (fixed ? ' fixed' : ''), role: 'dialog', 'aria-label': title, tabindex: '-1' }, this.bar, this.body, h('div', { class: 'rs' }, grip('sw'), grip('s'), grip('se')));
    const room = a.w - w - a.dock;
    Object.assign(this.el.style, { width: w + 'px', height: hh + 'px', left: Math.max(0, Math.min(room, 84 + n * 26)) + 'px', top: Math.max(0, Math.min(a.h - hh, (small ? a.dock + 4 : 34) + n * 24)) + 'px' });
    this.bar.addEventListener('pointerdown', e => { if (e.button === 0) this.drag(e); });
    this.bar.addEventListener('dblclick', e => { if (e.target.closest('button')) return; e.ctrlKey ? this.max() : this.shade(); });
    this.bar.addEventListener('contextmenu', e => { e.preventDefault(); e.stopPropagation(); this.menu(e); });
    this.el.addEventListener('pointerdown', e => { this.raise(); if (e.altKey && e.button === 0) this.drag(e); }, true);
    this.el.addEventListener('focusin', () => this.raise());
    desk.append(this.el); wins.push(this); this.raise(); dockState();
  }
  set title(t) { this.b.textContent = t; this.el.setAttribute('aria-label', t); if (this.tile) this.tile.firstChild.textContent = t; }
  get title() { return this.b.textContent; }
  raise() {
    if (this.el.classList.contains('top')) return;
    for (const w of wins) w.el.classList.toggle('top', w === this);
    this.el.style.zIndex = ++zTop;
  }
  drag(e) {
    const x = this.el.offsetLeft, y = this.el.offsetTop, a = area();
    drag(e, (dx, dy) => {
      let l = x + dx, t = Math.max(0, Math.min(a.h - 23, y + dy));
      const r = a.w - a.dock - this.el.offsetWidth;
      if (Math.abs(l) < 9) l = 0; if (Math.abs(l - r) < 9) l = r;
      l = Math.max(40 - this.el.offsetWidth, Math.min(a.w - 40, l));
      this.el.style.left = l + 'px'; this.el.style.top = t + 'px';
    });
  }
  resize(e, l) {
    const { offsetWidth: w, offsetHeight: hh, offsetLeft: x } = this.el;
    this.old = null;
    drag(e, (dx, dy) => {
      if (l === 'se') this.el.style.width = Math.max(180, w + dx) + 'px';
      if (l === 'sw') { const n = Math.max(180, w - dx); this.el.style.width = n + 'px'; this.el.style.left = x + w - n + 'px'; }
      this.el.style.height = Math.max(80, hh + dy) + 'px';
    });
  }
  shade() { this.el.classList.toggle('shade'); }
  max() {
    const s = this.el.style, a = area();
    if (this.old) { Object.assign(s, this.old); this.old = null; return; }
    this.old = { left: s.left, top: s.top, width: s.width, height: s.height };
    Object.assign(s, { left: 0, top: 0, width: a.w - a.dock + 'px', height: a.h + 'px' });
  }
  mini() {
    this.el.hidden = true;
    this.tile = h('button', { class: 'tile', title: 'Double-click to restore', onclick: e => { if (e.detail !== 1) this.unmini(); }, onpointerup: e => { if (e.pointerType === 'touch') this.unmini(); } }, h('span', {}, this.title), icon(this.ic));
    $('#mini').append(this.tile); show();
  }
  unmini() { this.tile?.remove(); this.tile = null; this.ws = ws; this.el.hidden = false; this.raise(); this.focus(); }
  focus() { this.raise(); this.onfocus ? this.onfocus() : (this.body.querySelector('input,textarea,.list,button') || this.el).focus({ preventScroll: true }); }
  close() {
    if (this.onclose?.() === false) return;
    this.el.remove(); this.tile?.remove(); wins.splice(wins.indexOf(this), 1); dockState();
    const n = wins.filter(w => w.ws === ws && !w.tile).sort((a, b) => b.el.style.zIndex - a.el.style.zIndex)[0]; n?.focus();
  }
  menu(e) {
    popup(e.clientX, e.clientY, this.title, [
      [this.old ? 'Unmaximize' : 'Maximize', () => this.max()], ['Miniaturize', () => this.mini()], ['Shade', () => this.shade()],
      ['Move to', prefs.ws.map((n, i) => [n, () => { this.ws = i; show(); }])], ['Close', () => this.close()]]);
  }
}
function show() { for (const w of wins) { w.el.hidden = !!w.tile || w.ws !== ws; if (w.tile) w.tile.hidden = false; } }
function goto(n) {
  ws = (n + prefs.ws.length) % prefs.ws.length; show();
  $('#clip b').textContent = prefs.ws[ws]; $('#clip u').textContent = ws + 1;
  const t = wins.filter(w => w.ws === ws && !w.tile).sort((a, b) => b.el.style.zIndex - a.el.style.zIndex)[0]; t?.focus();
}
function dockState() { document.querySelectorAll('#dock .tile[data-app]').forEach(t => t.classList.toggle('run', wins.some(w => w.app === t.dataset.app))); }

/* ---------- menus ---------- */
let menus = [];
function closeMenus(from = 0) { menus.splice(from).forEach(m => m.remove()); }
function popup(x, y, title, items, level = 0) {
  closeMenus(level);
  const ul = h('ul', { class: 'menu', role: 'menu', tabindex: '-1' }, title ? h('h2', {}, title) : null);
  const lis = [];
  const pick = i => { lis.forEach((l, j) => l.classList.toggle('sel', i === j)); ul.cur = i; };
  const sub = i => { const r = lis[i].getBoundingClientRect(); return popup(r.right - 2, r.top - 1, null, items[i][1], level + 1); };
  const run = i => { const f = items[i][1]; if (Array.isArray(f)) { sub(i).focus(); return; } if (f) { closeMenus(); f(); } };
  items.forEach((it, i) => {
    const li = h('li', { role: 'menuitem', class: Array.isArray(it[1]) ? 'sub' : it[1] ? '' : 'off', onpointerenter: () => { pick(i); closeMenus(level + 1); if (Array.isArray(it[1])) sub(i); }, onclick: () => run(i) }, it[0]);
    lis.push(li); ul.append(li);
  });
  ul.addEventListener('keydown', e => {
    const c = ul.cur ?? -1, n = lis.length;
    if (e.key === 'ArrowDown') pick((c + 1) % n); else if (e.key === 'ArrowUp') pick((c - 1 + n) % n);
    else if ((e.key === 'Enter' || e.key === 'ArrowRight') && c >= 0) { if (e.key === 'Enter' || Array.isArray(items[c][1])) run(c); }
    else if (e.key === 'Escape') closeMenus(); else if (e.key === 'ArrowLeft' && level) { closeMenus(level); menus[level - 1].focus(); } else return;
    e.preventDefault(); e.stopPropagation();
  });
  desk.append(ul); menus[level] = ul;
  const a = area(), r = ul.getBoundingClientRect();
  if (x + r.width > a.w) x = level ? menus[level - 1].getBoundingClientRect().left - r.width + 2 : a.w - r.width;
  ul.style.left = Math.max(0, x) + 'px'; ul.style.top = Math.max(0, Math.min(y, a.h - r.height)) + 'px';
  if (!level) ul.focus({ preventScroll: true });
  return ul;
}
addEventListener('pointerdown', e => { if (!e.target.closest('.menu')) closeMenus(); }, true);

/* ---------- dialogs ---------- */
function ask(title, text, { input, ok = 'OK', cancel = 'Cancel', type = 'text', extra } = {}) {
  return new Promise(res => {
    let done = v => { done = () => {}; res(v); w.close(); };
    const inp = input !== undefined ? h('input', { type, value: input, style: 'width:100%' }) : null;
    const form = h('form', { class: 'pad', onsubmit: e => { e.preventDefault(); done(inp ? inp.value : true); } },
      h('p', { style: 'margin:0 0 12px;white-space:pre-line;overflow-wrap:anywhere' }, text), inp,
      h('div', { class: 'row', style: 'justify-content:flex-end;padding:14px 0 0' },
        extra ? h('button', { type: 'button', onclick: () => done(extra) }, extra) : null,
        cancel ? h('button', { type: 'button', onclick: () => done(null) }, cancel) : null, h('button', { type: 'submit' }, ok)));
    const w = new Win({ title, icon: 'help', w: 360, h: 100, body: form, fixed: true, onclose: () => done(null) });
    w.el.style.height = 'auto';
    const a = area(); w.el.style.left = (a.w - w.el.offsetWidth) / 2 + 'px'; w.el.style.top = Math.max(0, (a.h - w.el.offsetHeight) / 3) + 'px';
    if (inp) { inp.focus(); const d = input.lastIndexOf('.'); inp.setSelectionRange?.(0, d > 0 ? d : input.length); } else form.querySelector('[type=submit]').focus();
  });
}
const tell = (title, text) => ask(title, text, { cancel: null });

/* ---------- server ---------- */
async function api(path, opt = {}) {
  let r;
  try { r = await fetch('/api/' + path, { ...opt, headers: { 'X-Puppy': '1' }, cache: 'no-store' }); }
  catch { throw new Error('The router is not answering.'); }
  if (r.status === 401 && !path.startsWith('login')) { login(); throw new Error('Please log in again.'); }
  if (!r.ok) throw new Error(await r.text() || r.statusText);
  return r;
}
const get = p => api(p).then(r => r.json()), text = p => api(p).then(r => r.text());
const post = (p, body = '') => api(p, { method: 'POST', body }).then(r => r.text());
const q = encodeURIComponent;
const guard = f => async (...a) => { try { return await f(...a); } catch (e) { tell('Something went wrong', e.message); } };

let loginUp;
async function login() {
  if (loginUp) return; loginUp = true;
  let info = {};
  try { info = await (await fetch('/api/hello', { cache: 'no-store' })).json(); } catch { }
  const setup = info.setup, err = h('p', { class: 'bad', role: 'alert' }), pw = h('input', { type: 'password', 'aria-label': 'Password', autocomplete: setup ? 'new-password' : 'current-password', placeholder: setup ? 'At least 6 characters' : 'Password' });
  const pw2 = setup ? h('input', { type: 'password', 'aria-label': 'Repeat password', autocomplete: 'new-password', placeholder: 'Same again' }) : null;
  const go = h('button', { type: 'submit' }, setup ? 'Set password' : 'Log in');
  const box = h('div', { id: 'login' }, h('form', {
    onsubmit: async e => {
      e.preventDefault(); err.textContent = '';
      if (setup && pw.value !== pw2.value) { err.textContent = 'The two passwords are different.'; return; }
      go.disabled = true;
      try { const r = await fetch('/api/' + (setup ? 'setup' : 'login'), { method: 'POST', body: pw.value, headers: { 'X-Puppy': '1' } }); if (!r.ok) throw new Error(await r.text()); box.remove(); loginUp = false; start(); }
      catch (x) { err.textContent = x.message; go.disabled = false; pw.select(); }
    }
  }, h('div', { class: 'in2' }, icon('puppy'), h('h1', {}, 'PuppyRouter'),
    h('p', {}, setup ? 'Welcome! Choose a password. It protects this desktop, SSH and the console, and the user name is root.' : `Password for root on ${info.host || 'puppy'}`), pw, pw2, err, go)));
  desk.append(box); pw.focus();
}
