// Desktop applications. SPDX-License-Identifier: MIT
'use strict';
const HOME = '/root', PREF = HOME + '/.puppy-desktop';
const BGS = [['Midnight', 'linear-gradient(135deg,#50507a,#1c1c30)'], ['Classic gray', '#6b6b84'], ['Forest', 'linear-gradient(160deg,#4e6b54,#16241b)'], ['Rust', 'linear-gradient(160deg,#8a5a44,#2b1712)'],
  ['Teal', '#2f6b6b'], ['Kennel', 'repeating-linear-gradient(90deg,#7a5a38 0 58px,#6b4e30 58px 60px)'], ['Blueprint', 'repeating-linear-gradient(0deg,#ffffff14 0 1px,transparent 1px 32px),repeating-linear-gradient(90deg,#ffffff14 0 1px,transparent 1px 32px),#25456b']];
const kb = n => n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB';
const dur = s => { const d = s / 86400 | 0, hh = s / 3600 % 24 | 0, m = s / 60 % 60 | 0; return (d ? d + 'd ' : '') + (d || hh ? hh + 'h ' : '') + m + 'm'; };
const base = p => p.split('/').pop(), join = (d, n) => (d === '/' ? '' : d) + '/' + n;
const savePrefs = () => api('put?p=' + q(PREF), { method: 'PUT', body: JSON.stringify(prefs) }).catch(() => { });
const setBg = i => { prefs.bg = i; desk.style.background = (BGS[i] || BGS[0])[1]; };
const open1 = (app, make) => { const w = wins.find(w => w.app === app); if (w) { w.tile ? w.unmini() : (w.ws = ws, show(), w.focus()); return w; } return make(); };

/* ---------- terminal ---------- */
function terminal(cmd) {
  const el = h('div'), name = cmd ? base(cmd) : 'Terminal';
  let sock, ended = false;
  const w = new Win({ title: name, icon: cmd ? 'prog' : 'term', app: 'term', w: 692, h: 452, body: el, onclose: () => { t.close(); ended = true; sock?.close(); } });
  const enc = new TextEncoder();
  const t = new Term(el, s => {
    if (sock?.readyState !== 1) { if (ended && s === '\r') { ended = false; t.reset(); conn(); } return; }
    const b = enc.encode(s);
    for (let i = 0; i < b.length; i += 2000) { const p = b.subarray(i, i + 2000), m = new Uint8Array(p.length + 1); m.set(p, 1); sock.send(m); }
  }, (c, r) => { if (sock?.readyState === 1) sock.send(new Uint8Array([1, c >> 8, c, r >> 8, r])); }, s => w.title = s || name);
  const conn = () => {
    sock = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?c=${t.cols}&r=${t.rows}${cmd ? '&x=' + q(cmd) : ''}`);
    sock.binaryType = 'arraybuffer';
    let up = false;
    sock.onopen = () => { up = true; t.size(t.cols, t.rows); };
    sock.onmessage = e => t.write(new Uint8Array(e.data));
    sock.onclose = () => { if (ended) return; ended = true; t.write(enc.encode(up ? '\r\n\x1b[0m\x1b[33m[finished: press Enter to start again]\x1b[0m\r\n' : '\x1b[31mCould not open a terminal. Close another one, or log in again.\x1b[0m\r\n')); if (!up) api('stat').catch(() => { }); };
  };
  w.onfocus = () => t.focus();
  requestAnimationFrame(() => { t.fit(); conn(); w.focus(); });
  return w;
}

/* ---------- editor ---------- */
async function editor(path) {
  let body = '', clean = '';
  if (path) {
    const r = await api('get?p=' + q(path)), n = +r.headers.get('content-length');
    if (n > 512 * 1024) throw new Error('That file is too big for the editor.');
    body = await r.text();
    if (body.includes('\0')) throw new Error('That is not a text file.');
  }
  clean = body;
  const ta = h('textarea', { class: 'ed', spellcheck: 'false', 'aria-label': 'Text' }), st = h('div', { class: 'stat' });
  ta.value = body;
  const mark = () => { w.title = (path ? base(path) : 'Untitled') + (ta.value !== clean ? ' *' : ''); };
  const pos = () => { const b = ta.value.slice(0, ta.selectionStart).split('\n'); st.textContent = `${path || 'not saved yet'}   line ${b.length}, column ${b.at(-1).length + 1}`; };
  const save = guard(async as => {
    let p = path;
    if (!p || as) { p = await ask('Save as', 'File name', { input: path || HOME + '/bin/program.sh', ok: 'Save' }); if (!p) return false; if (p[0] !== '/') p = join(HOME, p); }
    const v = ta.value;
    await api('put?p=' + q(p), { method: 'PUT', body: v });
    if (v.startsWith('#!')) await post(`chmod?m=755&p=${q(p)}`);
    path = p; clean = v; mark(); pos(); st.textContent = 'Saved ' + p; return true;
  });
  const w = new Win({
    title: 'Untitled', icon: 'edit', app: 'edit', w: 560, h: 420, body: [
      h('div', { class: 'row' }, h('button', { onclick: () => save() }, 'Save'), h('button', { onclick: () => save(true) }, 'Save as…'),
        h('button', { onclick: guard(async () => { if (ta.value !== clean || !path) if (!await save()) return; if (!ta.value.startsWith('#!')) { tell('Not a program', 'To run this file, start it with a line like\n#!/bin/sh   or   #!/usr/bin/lua'); return; } terminal(path); }) }, 'Run')), ta, st],
    onclose: () => {
      if (ta.value === clean || w.sure) return;
      ask('Unsaved changes', `Save changes to ${path ? base(path) : 'this new file'}?`, { ok: 'Save', extra: 'Discard' }).then(async a => { if (a === 'Discard' || (a && await save())) { w.sure = true; w.close(); } });
      return false;
    }
  });
  ta.addEventListener('input', () => { mark(); pos(); });
  ta.addEventListener('keyup', pos); ta.addEventListener('click', pos);
  ta.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); save(); }
    if (e.key === 'Tab' && !e.shiftKey && !e.ctrlKey) { e.preventDefault(); document.execCommand('insertText', false, '\t'); }
  });
  mark(); pos(); ta.focus(); ta.setSelectionRange(0, 0);
  return w;
}

/* ---------- files ---------- */
function files(dir = HOME) {
  let cur = dir, ents = [], sel = null;
  const addr = h('input', { class: 'grow', 'aria-label': 'Folder', onkeydown: e => { if (e.key === 'Enter') go(addr.value); } });
  const tb = h('tbody'), st = h('div', { class: 'stat' }), up = h('input', { type: 'file', multiple: true, hidden: true, onchange: () => { put(up.files); up.value = ''; } });
  const list = h('div', { class: 'list', tabindex: '0' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Name'), h('th', { class: 'n' }, 'Size'), h('th', {}, 'Changed'), h('th', {}, 'Mode'))), tb));
  const w = new Win({
    title: 'Files', icon: 'files', app: 'files', w: 560, h: 380, body: [
      h('div', { class: 'row' }, h('button', { onclick: () => go(cur.replace(/\/[^/]*$/, '') || '/') }, 'Up'), h('button', { onclick: () => go(HOME) }, 'Home'), addr),
      h('div', { class: 'row', style: 'padding-top:0' }, h('button', { onclick: () => mk(false) }, 'New file'), h('button', { onclick: () => mk(true) }, 'New folder'), h('button', { onclick: () => up.click() }, 'Upload'), up), list, st]
  });
  const go = guard(async p => {
    const r = await get('ls?p=' + q(p));
    cur = r.p; ents = r.e.sort((a, b) => (a[1] !== 'd') - (b[1] !== 'd') || a[0].localeCompare(b[0])); sel = null;
    addr.value = cur; w.title = cur === HOME ? 'Files' : base(cur) || '/'; tb.replaceChildren();
    ents.forEach((e, i) => {
      const [n, t, s, m, mode, ln] = e, ico = t === 'd' ? 'dir' : mode & 0o111 && t === 'f' ? 'prog' : 'file';
      tb.append(h('tr', { onclick: () => pick(i), ondblclick: () => act(e), onpointerup: ev => { if (ev.pointerType === 'touch' && sel === i) act(e); }, oncontextmenu: ev => { ev.preventDefault(); ev.stopPropagation(); pick(i); ctx(ev, e); } },
        h('td', {}, icon(ico, ''), n + (ln ? ' →' : '')), h('td', { class: 'n' }, t === 'f' ? kb(s) : ''), h('td', {}, new Date(m * 1000).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })), h('td', {}, mode.toString(8))));
    });
    if (!ents.length) tb.append(h('tr', {}, h('td', { colSpan: 4 }, 'This folder is empty.')));
    info();
  });
  const info = async () => { const n = `${ents.length} item${ents.length === 1 ? '' : 's'}`; st.textContent = n; try { const s = await get('stat'); st.textContent = `${n}, ${kb(s.fs[1] * 1024)} of storage free`; } catch { } };
  const pick = i => { sel = i; [...tb.children].forEach((r, j) => r.classList.toggle('sel', j === i)); tb.children[i]?.scrollIntoView({ block: 'nearest' }); };
  const P = e => join(cur, e[0]);
  const act = guard(async e => {
    if (e[1] === 'd') return go(P(e));
    if (e[1] !== 'f') return tell('Not a file', 'That is a device or a socket, so there is nothing to open.');
    if (e[4] & 0o111) { const a = await ask(e[0], 'This is a program.', { ok: 'Run', extra: 'Edit' }); if (!a) return; if (a !== 'Edit') return terminal(P(e)); }
    await editor(P(e));
  });
  const ctx = (ev, e) => popup(ev.clientX, ev.clientY, e[0], [
    ['Open', () => act(e)], e[1] === 'f' && ['Edit', guard(() => editor(P(e)))], e[1] === 'f' && ['Download', () => h('a', { href: '/api/get?dl=1&p=' + q(P(e)), download: e[0] }).click()],
    e[1] === 'f' && [e[4] & 0o111 ? 'Make not runnable' : 'Make runnable', guard(async () => { await post(`chmod?m=${(e[4] & 0o111 ? e[4] & ~0o111 : e[4] | 0o755).toString(8)}&p=${q(P(e))}`); go(cur); })],
    ['Rename…', guard(async () => { const n = await ask('Rename', 'New name', { input: e[0], ok: 'Rename' }); if (n && n !== e[0]) { await post(`mv?p=${q(P(e))}&to=${q(n[0] === '/' ? n : join(cur, n))}`); go(cur); } })],
    ['Delete…', () => del(e)]].filter(Boolean));
  const del = guard(async e => { if (await ask('Delete', `Delete ${e[0]}${e[1] === 'd' ? ' and everything inside it' : ''}? This cannot be undone.`, { ok: 'Delete' })) { await post('rm?p=' + q(P(e))); go(cur); } });
  const mk = guard(async d => {
    const n = await ask(d ? 'New folder' : 'New file', 'Name', { input: '', ok: 'Create' }); if (!n) return;
    if (ents.some(e => e[0] === n)) throw new Error(`${n} already exists.`);
    if (d) await post('mkdir?p=' + q(join(cur, n))); else { await api('put?p=' + q(join(cur, n)), { method: 'PUT', body: '' }); await editor(join(cur, n)); }
    go(cur);
  });
  const put = guard(async fs => {
    for (const f of fs) {
      if (ents.some(e => e[0] === f.name) && !await ask('Replace', `${f.name} already exists. Replace it?`, { ok: 'Replace' })) continue;
      st.textContent = `Uploading ${f.name}…`; await api('put?p=' + q(join(cur, f.name)), { method: 'PUT', body: f });
    }
    go(cur);
  });
  list.addEventListener('dragover', e => e.preventDefault());
  list.addEventListener('drop', e => { e.preventDefault(); put(e.dataTransfer.files); });
  list.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') pick(Math.min(ents.length - 1, (sel ?? -1) + 1)); else if (e.key === 'ArrowUp') pick(Math.max(0, (sel ?? 1) - 1));
    else if (e.key === 'Enter' && sel !== null) act(ents[sel]); else if (e.key === 'Delete' && sel !== null) del(ents[sel]); else if (e.key === 'Backspace') go(cur.replace(/\/[^/]*$/, '') || '/'); else return;
    e.preventDefault();
  });
  w.onfocus = () => list.focus({ preventScroll: true });
  go(cur); return w;
}

/* ---------- live statistics ---------- */
const hist = { cpu: [], mem: [], rx: [], tx: [] };
let last, live;
function plot(c, series, max, unit) {
  const r = devicePixelRatio || 1, W = c.clientWidth, H = c.clientHeight; if (!W) return;
  if (c.width !== W * r) { c.width = W * r; c.height = H * r; }
  const g = c.getContext('2d'); g.setTransform(r, 0, 0, r, 0, 0); g.clearRect(0, 0, W, H);
  g.strokeStyle = '#1d3a2a'; g.lineWidth = 1; g.beginPath(); for (let i = 1; i < 4; i++) { g.moveTo(0, H * i / 4 | 0); g.lineTo(W, H * i / 4 | 0); } g.stroke();
  const top = max || Math.max(1024, ...series.flatMap(s => s[0])) * 1.15;
  for (const [d, col, fill] of series) {
    g.beginPath(); d.forEach((v, i) => g.lineTo(W - (d.length - 1 - i) * W / 59, H - 1 - v / top * (H - 4)));
    g.strokeStyle = col; g.lineWidth = 1.5; g.stroke();
    if (fill && d.length > 1) { g.lineTo(W, H); g.lineTo(W - (d.length - 1) * W / 59, H); g.fillStyle = col + '40'; g.fill(); }
  }
  if (unit) { g.fillStyle = '#9fe8bf'; g.font = '10px sans-serif'; g.fillText(unit, 4, 11); }
}
async function tick() {
  if (document.hidden || loginUp) return;
  let s; try { s = await get('stat'); } catch { $('#net').textContent = 'offline'; return; }
  if (last) {
    const dt = Math.max(1, s.up - last.up), n = s.net.eth1 || s.net['br-lan'] || [0, 0], o = last.net.eth1 && s.net.eth1 ? last.net.eth1 : last.net['br-lan'] || n;
    const add = (a, v) => { a.push(v); if (a.length > 60) a.shift(); };
    add(hist.cpu, 100 * (s.cpu[0] - last.cpu[0]) / Math.max(1, s.cpu[1] - last.cpu[1])); add(hist.mem, 100 * (1 - s.mem[1] / s.mem[0]));
    add(hist.rx, Math.max(0, n[0] - o[0]) / dt); add(hist.tx, Math.max(0, n[1] - o[1]) / dt);
  }
  last = s; plot($('#cpu'), [[hist.cpu, '#5fe39a', 1]], 100);
  $('#net').textContent = `cpu ${Math.round(hist.cpu.at(-1) || 0)}%`;
  live?.(s);
}
function clock() {
  // Show the router's own time. Until it has been set from the internet, show the browser's.
  const n = new Date(), r = last && Math.abs(last.time * 1000 - n) < 864e5, d = new Date(r ? (last.time + last.off) * 1000 : n - n.getTimezoneOffset() * 6e4);
  const f = o => d.toLocaleDateString('en-GB', { timeZone: 'UTC', ...o });
  $('#clock').replaceChildren(h('big', {}, d.toISOString().slice(11, 16)), f({ weekday: 'short' }), h('br'), f({ day: 'numeric', month: 'short' }));
  $('#clock').title = r ? 'Router time' : 'Browser time (the router clock is not set yet)';
}
function monitor() {
  return open1('mon', () => {
    const c = [h('canvas', { class: 'g' }), h('canvas', { class: 'g' }), h('canvas', { class: 'g' })], tb = h('tbody'), st = h('div', { class: 'stat' });
    let prev = {}, sel = null, n = 0, t0;
    const kill = h('button', { disabled: true, onclick: guard(async () => { if (await ask('Stop process', `Stop process ${sel}? Unsaved work in it is lost.`, { ok: 'Stop' })) { await post('kill?pid=' + sel); n = 0; } }) }, 'Stop process');
    const w = new Win({ title: 'System monitor', icon: 'mon', app: 'mon', w: 600, h: 430, body: [h('div', { class: 'graphs' }, c), h('div', { class: 'row', style: 'padding-top:0' }, kill, h('span', { class: 'grow' })), h('div', { class: 'list', tabindex: '0' }, h('table', {}, h('thead', {}, h('tr', {}, ['PID', 'CPU', 'Memory'].map(x => h('th', { class: 'n' }, x)), h('th', {}, 'Program'))), tb)), st], onclose: () => { live = null; } });
    live = async s => {
      plot(c[0], [[hist.cpu, '#5fe39a', 1]], 100, `CPU ${Math.round(hist.cpu.at(-1) || 0)}%`);
      plot(c[1], [[hist.mem, '#8fb0ff', 1]], 100, `Memory ${kb((s.mem[0] - s.mem[1]) * 1024)} of ${kb(s.mem[0] * 1024)}`);
      plot(c[2], [[hist.rx, '#ffd75f', 1], [hist.tx, '#ff7b72']], 0, `In ${kb(Math.round(hist.rx.at(-1) || 0))}/s, out ${kb(Math.round(hist.tx.at(-1) || 0))}/s`);
      st.textContent = `Up ${dur(s.up)}, load ${s.load.join(' ')}, ${s.procs} processes`;
      if (n++ % 2 || w.el.hidden) return;
      let ps; try { ps = await get('ps'); } catch { return; }
      const all = s.cpu[1], d = t0 ? Math.max(1, all - t0) : 0; t0 = all;
      const rows = ps.map(p => [...p, d && prev[p[0]] !== undefined ? 100 * (p[4] - prev[p[0]]) / d : 0]); prev = {}; ps.forEach(p => prev[p[0]] = p[4]);
      rows.sort((a, b) => b[6] - a[6] || b[3] - a[3]);
      if (!rows.some(r => r[0] === sel)) { sel = null; kill.disabled = true; }
      tb.replaceChildren(...rows.map(r => h('tr', { class: r[0] === sel ? 'sel' : '', onclick: e => { sel = r[0]; kill.disabled = false; [...tb.children].forEach(x => x.classList.toggle('sel', x === e.currentTarget)); } }, h('td', { class: 'n' }, r[0]), h('td', { class: 'n' }, r[6].toFixed(0) + '%'), h('td', { class: 'n' }, r[3] ? kb(r[3] * 1024) : ''), h('td', { class: 'w' }, r[5]))));
    };
    tick(); return w;
  });
}

/* ---------- settings ---------- */
function settings(tab = 'Network') {
  return open1('prefs', () => {
    const pane = h('div', { class: 'pad' }), tabs = h('div', { class: 'tabs', role: 'tablist' });
    const w = new Win({ title: 'Settings', icon: 'prefs', app: 'prefs', w: 520, h: 440, body: [tabs, pane] });
    let conf = {};
    const load = async () => { conf = {}; for (const m of (await get('conf')).matchAll(/^([A-Z_0-9]+)='(.*)'$/gm)) conf[m[1]] = m[2]; };
    const store = async (ch, act, note) => {
      await load(); Object.assign(conf, ch);
      for (const v of Object.values(conf)) if (/['\n]/.test(v)) throw new Error("Settings cannot contain a ' character.");
      await post('conf', Object.entries(conf).map(([k, v]) => `${k}='${v}'\n`).join(''));
      if (act) { api('run?a=' + act, { method: 'POST' }).catch(() => { }); }
      if (note) tell('Settings saved', note);
    };
    const f = (label, el, hint) => { const id = 'f' + Math.random().toString(36).slice(2); el.id = id; return [h('label', { for: id }, label), el, hint ? h('div', { class: 'hint' }, hint) : null]; };
    const inp = (v, o = {}) => h('input', { value: v ?? '', ...o }), chk = v => h('input', { type: 'checkbox', checked: v === 'on' }), on = c => c.checked ? 'on' : 'off';
    const sel = (v, os) => h('select', {}, os.map(([k, t]) => h('option', { value: k, selected: k === v }, t)));
    const save = f => h('div', { class: 'full row', style: 'justify-content:flex-end;padding:0' }, h('button', { onclick: guard(f) }, 'Save and apply'));
    const pages = {
      async Network() {
        const [ports, info] = await Promise.all([text('ports'), text('netinfo')]);
        const L = info.trim().split('\n').map(l => l.split(' ')), wan = L.find(l => l[0] === 'wan') || [], leases = L.filter(l => l[0] === 'lease');
        const host = inp(conf.HOSTNAME), ip = inp(conf.LAN_IP), dhcp = chk(conf.DHCP), wn = chk(conf.WAN);
        const wt = wan[1] === 'none' ? 'Not connected.' : wan[1] === 'clash' ? `The WAN side uses the same network as the LAN (${wan[2]}). Change the router address below, for example to 192.168.77.1.` : `Connected as ${wan[1]}, gateway ${wan[2] || 'none'}.`;
        return [h('div', { class: 'group' }, h('h3', {}, 'Ports'), h('div', { class: 'row', style: 'gap:16px;padding:0 0 8px' }, ports.trim().split('\n').filter(Boolean).map(l => { const [n, s, v] = l.split(' '); return h('span', { style: 'display:flex;gap:6px;align-items:center' }, h('i', { class: 'lamp' + (s === 'up' ? ' on' : '') }), `${n} ${s === 'up' ? (v || '') + ' Mbit' : 'unplugged'}`); })), h('p', { class: wan[1] === 'clash' ? 'bad' : '', style: 'margin:0' }, 'Internet: ' + wt)),
        h('div', { class: 'group form' }, f('Name', host, 'Reachable as name.lan and puppy.lan.'), f('Router address', ip), f('Hand out addresses', dhcp, 'DHCP and DNS for devices on the LAN.'), f('Use the WAN port', wn, 'Share the internet connection plugged into WAN.'),
          save(async () => {
            if (!/^[a-zA-Z0-9][a-zA-Z0-9-]{0,30}$/.test(host.value)) throw new Error('The name can use letters, digits and dashes.');
            const o = ip.value.split('.'); if (o.length !== 4 || o.some(x => !/^\d{1,3}$/.test(x) || x > 255) || !(o[0] === '10' || (o[0] === '192' && o[1] === '168') || (o[0] === '172' && o[1] > 15 && o[1] < 32)) || ['0', '255'].includes(o[3])) throw new Error('Use a private address such as 192.168.1.1 or 10.0.0.1.');
            const moved = ip.value !== conf.LAN_IP;
            await store({ HOSTNAME: host.value, LAN_IP: ip.value, DHCP: on(dhcp), WAN: on(wn) }, 'net', moved ? `The router is moving to http://${ip.value}/\nReconnect your cable or Wi-Fi so this computer gets a new address, then open that page.` : 'Network settings are being applied.');
          })),
        h('div', { class: 'group' }, h('h3', {}, 'Devices given an address'), leases.length ? leases.map(l => h('div', {}, `${l[1]}   ${l[3] || 'unnamed'}   ${l[2]}`)) : h('p', { style: 'margin:0' }, 'None yet.'))];
      },
      async 'Wi-Fi'() {
        const info = await text('netinfo'), up = /^wifi on$/m.test(info);
        const en = chk(conf.WIFI), ss = inp(conf.WIFI_SSID, { maxLength: 32 }), k = inp(conf.WIFI_KEY, { type: 'password', maxLength: 63, autocomplete: 'off' }), sh = h('input', { type: 'checkbox', onchange: () => k.type = sh.checked ? 'text' : 'password' });
        const ch = sel(conf.WIFI_CHANNEL, [...Array(11)].map((_, i) => [String(i + 1), 'Channel ' + (i + 1)])), co = inp(conf.WIFI_COUNTRY, { maxLength: 2, size: 4 });
        return [h('div', { class: 'group' }, h('span', { style: 'display:flex;gap:6px;align-items:center' }, h('i', { class: 'lamp' + (up ? ' on' : '') }), up ? 'Wi-Fi is on.' : 'Wi-Fi is off.')),
        h('div', { class: 'group form' }, f('Wi-Fi on', en), f('Network name', ss), f('Password', k, '8 to 63 characters, WPA2.'), f('Show password', sh), f('Channel', ch), f('Country code', co, 'Two letters, such as US or IT. Leave empty for worldwide-safe limits.'),
          save(async () => {
            if (en.checked && (k.value.length < 8 || /[^ -~]/.test(k.value))) throw new Error('The password needs 8 to 63 plain characters.');
            if (en.checked && !ss.value.trim()) throw new Error('Give the network a name.');
            if (co.value && !/^[a-zA-Z]{2}$/.test(co.value)) throw new Error('The country code is two letters.');
            await store({ WIFI: on(en), WIFI_SSID: ss.value, WIFI_KEY: k.value, WIFI_CHANNEL: ch.value, WIFI_COUNTRY: co.value.toUpperCase() }, 'net', 'Wi-Fi settings are being applied. This takes a few seconds.');
          }))];
      },
      async System() {
        const ssh = chk(conf.SSH), ntp = chk(conf.NTP), tz = inp(conf.TZ), a = inp('', { type: 'password', autocomplete: 'current-password' }), b = inp('', { type: 'password', autocomplete: 'new-password' }), c = inp('', { type: 'password', autocomplete: 'new-password' });
        return [h('div', { class: 'group form' }, f('SSH server', ssh, 'Applies after a restart.'), f('Set clock from internet', ntp), f('Time zone', tz, 'Applies after a restart. POSIX style: UTC0, EST5EDT,M3.2.0,M11.1.0 or CET-1CEST,M3.5.0,M10.5.0/3'), save(async () => { if (!/^[A-Za-z0-9<>+,.:\/-]{3,60}$/.test(tz.value)) throw new Error('That time zone does not look right.'); await store({ SSH: on(ssh), NTP: on(ntp), TZ: tz.value }, 'time', 'System settings saved.'); })),
        h('form', { class: 'group form', onsubmit: guard(async e => { e.preventDefault(); if (b.value !== c.value) throw new Error('The two new passwords are different.'); await post('passwd', a.value + '\n' + b.value); a.value = b.value = c.value = ''; tell('Password changed', 'Other logged-in browsers were signed out.'); }) }, f('Current password', a), f('New password', b), f('Repeat', c), h('div', { class: 'full row', style: 'justify-content:flex-end;padding:0' }, h('button', { type: 'submit' }, 'Change password')))];
      },
      async Desktop() {
        const names = prefs.ws.map(n => inp(n, { maxLength: 12, onchange: e => { prefs.ws[names.indexOf(e.target)] = e.target.value || 'Desk'; savePrefs(); goto(ws); } }));
        return [h('div', { class: 'group' }, h('h3', {}, 'Background'), h('div', { class: 'row', style: 'padding:0' }, BGS.map(([n, b], i) => h('button', { 'aria-label': n, title: n, style: `width:72px;height:48px;background:${b}`, onclick: () => { setBg(i); savePrefs(); } })))), h('div', { class: 'group form' }, names.map((n, i) => f('Workspace ' + (i + 1), n)))];
      },
      async Firmware() {
        const s = await get('stat'), fw = h('input', { type: 'file', accept: '.bin' }), bk = h('input', { type: 'file', accept: '.gz,.tgz' }), out = h('p', { role: 'status', style: 'white-space:pre-line;margin:9px 0 0' });
        const send = async (file, to) => { if (!file) throw new Error('Choose a file first.'); out.textContent = 'Uploading…'; await api('put?p=' + to, { method: 'PUT', body: file }); };
        return [h('div', { class: 'group' }, h('p', { style: 'margin:0' }, `${s.ver}, Linux ${s.kernel}. Storage: ${s.storage === 'flash' ? `${kb(s.fs[1] * 1024)} free of ${kb(s.fs[0] * 1024)}.` : 'running from RAM, so nothing is being saved.'}`)),
        h('div', { class: 'group' }, h('h3', {}, 'Update'), h('p', {}, 'Install a new firmware file. Settings and small home folders are kept.'), h('div', { class: 'row', style: 'padding:0' }, fw, h('button', { onclick: guard(async () => {
          await send(fw.files[0], '/tmp/firmware.bin'); const r = (await post('run?a=checkfw')).trim(); out.textContent = '';
          if (!r.startsWith('ok')) throw new Error(r.replace(/^error: /, 'Not installed: '));
          if (!await ask('Install firmware', `${fw.files[0].name} looks right for this router.\n\nInstalling takes about 2 minutes. Do not unplug the router while its power light is blinking.`, { ok: 'Install' })) return;
          out.textContent = await post('run?a=upgrade');
        }) }, 'Check and install')), out),
        h('div', { class: 'group' }, h('h3', {}, 'Backup'), h('p', {}, 'A backup holds every file you changed, including passwords.'), h('div', { class: 'row', style: 'padding:0 0 9px' }, h('button', { onclick: () => h('a', { href: '/api/backup', download: '' }).click() }, 'Download backup')), h('div', { class: 'row', style: 'padding:0' }, bk, h('button', { onclick: guard(async () => { await send(bk.files[0], '/tmp/restore.tar.gz'); out.textContent = ''; tell('Restore', (await post('run?a=restore')).trim()); }) }, 'Restore'))),
        h('div', { class: 'group' }, h('h3', {}, 'Power'), h('div', { class: 'row', style: 'padding:0' }, h('button', { onclick: () => power('reboot') }, 'Restart'), h('button', { onclick: () => power('poweroff') }, 'Shut down'), h('button', { onclick: () => power('reset') }, 'Erase everything…')))];
      }
    };
    const go = guard(async n => { [...tabs.children].forEach(b => b.classList.toggle('on', b.textContent === n)); await load(); pane.replaceChildren(...(await pages[n]()).flat()); pane.scrollTop = 0; });
    w.go = go; tabs.append(...Object.keys(pages).map(n => h('button', { role: 'tab', onclick: () => go(n) }, n))); go(tab); return w;
  });
}
const power = guard(async a => {
  const t = { reboot: ['Restart', 'Restart the router? Running programs are stopped.'], poweroff: ['Shut down', 'Shut down? To start again, unplug the router and plug it back in.'], reset: ['Erase everything', 'Erase all settings, files and passwords, and go back to a fresh PuppyRouter? This cannot be undone.'] }[a];
  if (await ask(t[0], t[1], { ok: t[0] })) tell(t[0], await post('run?a=' + a));
});

/* ---------- lights ---------- */
function lights() {
  return open1('lights', () => {
    const tb = h('div', { class: 'form' }), p = h('div', { class: 'pad' }, h('p', { style: 'margin:0 0 10px' }, 'The lights on the front of the router are yours. Changes last until the next restart.'), tb);
    const w = new Win({ title: 'Lights', icon: 'lights', app: 'lights', w: 340, h: 380, body: p });
    const load = guard(async () => {
      const l = await get('leds'); if (!l.length) { tb.replaceChildren(h('p', { class: 'full' }, 'This computer has no lights to control.')); return; }
      tb.replaceChildren(...l.sort((a, b) => a[0].localeCompare(b[0])).flatMap(([n, t, b]) => {
        const v = t === 'none' ? (b ? 'on' : 'off') : t, opts = [['off', 'Off'], ['on', 'On'], ['timer', 'Blink'], ['heartbeat', 'Heartbeat']]; if (!opts.some(o => o[0] === v)) opts.push([v, 'Automatic']);
        const s = h('select', { 'aria-label': n, onchange: guard(async () => { const x = s.value, o = x === 'on' || x === 'off'; await post(`led?n=${q(n)}&t=${o ? 'none' : q(x)}${o ? '&b=' + (x === 'on' ? 1 : 0) : ''}`); lamp.className = 'lamp' + (x !== 'off' ? ' on' : ''); }) }, opts.map(o => h('option', { value: o[0], selected: o[0] === v }, o[1])));
        const lamp = h('i', { class: 'lamp' + (v !== 'off' ? ' on' : '') });
        return [h('label', { style: 'display:flex;gap:8px;align-items:center' }, lamp, n.replace(/^green:/, '')), s];
      }));
    });
    load(); return w;
  });
}

/* ---------- programs, doom, about ---------- */
function programs() {
  return open1('progs', () => {
    const g = h('div', { class: 'apps', style: 'flex:1' }), w = new Win({ title: 'Programs', icon: 'apps', app: 'progs', w: 440, h: 340, body: [g, h('div', { class: 'stat' }, 'Put your own programs in /root/bin')] });
    const load = guard(async () => {
      const l = await get('apps');
      g.replaceChildren(h('button', { onclick: doom }, icon('doom'), 'Doom'), ...l.sort((a, b) => a[1].localeCompare(b[1])).map(([p, t]) => h('button', { title: t, onclick: () => terminal(p), oncontextmenu: e => { e.preventDefault(); e.stopPropagation(); popup(e.clientX, e.clientY, base(p), [['Run', () => terminal(p)], ['View source', guard(() => editor(p))]]); } }, icon('prog'), t.split(' - ')[0])));
    });
    w.onfocus = () => { load(); w.el.focus({ preventScroll: true }); }; load(); return w;
  });
}
/* ---------- doom: runs on the router, this is its screen, speaker and keyboard ---------- */
const WAD = {   // the game data stays in this browser, it is too big for the router's flash
  db: () => new Promise((ok, no) => { const r = indexedDB.open('puppy', 1); r.onupgradeneeded = () => r.result.createObjectStore('files'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); }),
  async get() { try { const d = await this.db(); return await new Promise(ok => { const r = d.transaction('files').objectStore('files').get('wad'); r.onsuccess = () => ok(r.result); r.onerror = () => ok(); }); } catch { } },
  async set(b) { try { const d = await this.db(); await new Promise((ok, no) => { const t = d.transaction('files', 'readwrite'); t.objectStore('files').put(b, 'wad'); t.oncomplete = ok; t.onerror = t.onabort = no; }); } catch { } }
};
const DKEYS = { ArrowUp: 173, ArrowDown: 175, ArrowLeft: 172, ArrowRight: 174, ControlLeft: 163, ControlRight: 163, Space: 162, ShiftLeft: 182, ShiftRight: 182, AltLeft: 184, AltRight: 184, Escape: 27, Enter: 13, NumpadEnter: 13, Tab: 9, Backspace: 127, Pause: 255, Equal: 61, Minus: 45, Comma: 44, Period: 46, Slash: 47, Semicolon: 59, Quote: 39, BracketLeft: 91, BracketRight: 93, Backslash: 92 };
for (let i = 1; i < 11; i++) DKEYS['F' + i] = 186 + i; DKEYS.F11 = 215; DKEYS.F12 = 216;
for (let i = 0; i < 26; i++) DKEYS['Key' + String.fromCharCode(65 + i)] = 97 + i;
for (let i = 0; i < 10; i++) DKEYS['Digit' + i] = 48 + i;
const DMOVE = { KeyW: 173, KeyS: 175, KeyA: 160, KeyD: 161 };   // these letters also walk
function doom() {
  return open1('doom', () => {
    const cv = h('canvas', { width: 320, height: 200, tabindex: 0, 'aria-label': 'Doom' }), box = h('div', { class: 'doom' }, cv), note = h('span', { class: 'grow' }, 'Starting…');
    const lock = () => cv.requestPointerLock?.(), full = () => box.requestFullscreen?.().then(() => cv.focus()).catch(() => { });
    const w = new Win({ title: 'Doom', icon: 'doom', app: 'doom', w: 650, h: 540, body: [box, h('div', { class: 'stat row', style: 'justify-content:space-between' }, note, h('button', { onclick: full }, 'Full screen'))], onclose: () => { over = true; sock?.close(); au?.close().catch(() => { }); } });
    const g = cv.getContext('2d'), im = g.createImageData(320, 200), px = new Uint32Array(im.data.buffer), idx = new Uint8Array(64000), pal = new Uint32Array(256);
    let sock, au, over = false, up = false, buf = new Uint8Array(1 << 18), len = 0, paint = false, dx = 0; const snd = {}, chan = {}, held = new Set();
    const say = (...a) => { if (sock?.readyState === 1) sock.send(new Uint8Array([0, ...a])); };
    const mix = (c, vol, sep) => { c.g.gain.value = vol / 127; c.p.pan.value = Math.max(-1, Math.min(1, (sep - 128) / 128)); };
    const hush = c => { try { chan[c]?.s.stop(); } catch { } delete chan[c]; };
    const take = (t, d) => {
      if (t === 'P') { for (let i = 0; i < 256; i++) pal[i] = 0xff000000 | d[i * 3 + 2] << 16 | d[i * 3 + 1] << 8 | d[i * 3]; paint = true; }
      else if (t === 'F') { for (let i = 0, o = 0; i + 4 <= d.length;) { o += (d[i] << 8 | d[i + 1]) * 4; const n = (d[i + 2] << 8 | d[i + 3]) * 4; idx.set(d.subarray(i + 4, i + 4 + n), o); o += n; i += 4 + n; } paint = true; say(2, 0); }
      else if (t === 'L') { const n = Math.min(d.length - 9, d[5] | d[6] << 8 | d[7] << 16), rate = d[3] | d[4] << 8; if (au && n > 0) try { const b = au.createBuffer(1, n, Math.max(8000, rate)), c = b.getChannelData(0); for (let i = 0; i < n; i++) c[i] = (d[9 + i] - 128) / 128; snd[d[0]] = b; } catch { } }
      else if (t === 'S') { hush(d[0]); if (au && snd[d[1]]) { const c = { s: au.createBufferSource(), g: au.createGain(), p: au.createStereoPanner() }; c.s.buffer = snd[d[1]]; c.s.connect(c.g).connect(c.p).connect(au.destination); mix(c, d[2], d[3]); c.s.start(); chan[d[0]] = c; } }
      else if (t === 'V') { if (chan[d[0]]) mix(chan[d[0]], d[1], d[2]); }
      else if (t === 'X') hush(d[0]);
    };
    const draw = () => {
      if (over) return; requestAnimationFrame(draw);
      if (dx) { const v = Math.max(-127, Math.min(127, Math.round(dx))); dx = 0; say(3, v & 255); }
      if (paint) { paint = false; for (let i = 0; i < 64000; i++) px[i] = pal[idx[i]]; g.putImageData(im, 0, 0); }
    };
    const fed = e => {
      const d = new Uint8Array(e.data); if (len + d.length > buf.length) { const n = new Uint8Array((len + d.length) * 2); n.set(buf.subarray(0, len)); buf = n; }
      buf.set(d, len); len += d.length; let i = 0;
      while (len - i >= 4) { const n = buf[i + 1] << 16 | buf[i + 2] << 8 | buf[i + 3]; if (len - i < 4 + n) break; take(String.fromCharCode(buf[i]), buf.subarray(i + 4, i + 4 + n)); i += 4 + n; }
      if (i) { buf.copyWithin(0, i, len); len -= i; }
    };
    const key = (code, down) => { if (!DKEYS[code]) return false; if (down) held.add(code); else if (!held.delete(code)) return true; if (DMOVE[code]) say(+down, DMOVE[code]); say(+down, DKEYS[code]); return true; };
    const letGo = () => { for (const c of [...held]) key(c, false); say(0, 163); };
    cv.addEventListener('keydown', e => { if (e.metaKey) return; if (e.repeat ? DKEYS[e.code] : key(e.code, true)) { e.preventDefault(); e.stopPropagation(); } });
    cv.addEventListener('keyup', e => { if (key(e.code, false)) e.preventDefault(); });
    cv.addEventListener('blur', letGo);
    cv.addEventListener('mousedown', e => { cv.focus(); if (document.pointerLockElement === cv) say(1, e.button === 2 ? 162 : 163); else if (e.button === 0) lock(); });
    cv.addEventListener('mouseup', e => { if (document.pointerLockElement === cv) say(0, e.button === 2 ? 162 : 163); });
    cv.addEventListener('mousemove', e => { if (document.pointerLockElement === cv) dx += e.movementX / 2; });
    cv.addEventListener('contextmenu', e => { e.preventDefault(); e.stopPropagation(); });
    const locked = () => { if (over) return document.removeEventListener('pointerlockchange', locked); if (document.pointerLockElement !== cv) { say(0, 163); say(0, 162); } };
    document.addEventListener('pointerlockchange', locked);
    const fail = m => { over = true; box.replaceChildren(h('div', { class: 'pad' }, h('p', {}, m), h('button', { onclick: () => { w.close(); doom(); } }, 'Try again'))); note.textContent = 'Not running'; };
    const run = async wad => {
      box.replaceChildren(cv); note.textContent = 'Sending the game data to the router…';
      try { au = au || new AudioContext(); au.resume().catch(() => { }); } catch { }
      try { await api('put?p=/tmp/doom1.wad', { method: 'PUT', body: wad }); } catch (e) { return fail(e.message); }
      if (over) return; note.textContent = 'Loading…';
      sock = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?k=1&x=/usr/bin/doom`); sock.binaryType = 'arraybuffer';
      sock.onmessage = e => { if (!up) { up = true; note.textContent = 'Arrows or WASD walk, Ctrl fires, Space opens, Esc is the menu. Click to use the mouse.'; } fed(e); };
      sock.onclose = async () => { if (over) return; let l = ''; try { l = await text('get?p=/tmp/log/doom'); } catch { } l = l.trim().split('\n').pop(); /error/i.test(l) || !up ? fail(l || 'Doom did not start. Close other terminals and try again.') : w.close(); };
      cv.focus(); draw();
    };
    const choose = () => {
      const f = h('input', { type: 'file', accept: '.wad', 'aria-label': 'Doom data file' }), bad = h('p', { class: 'bad' });
      f.onchange = async () => {
        const b = f.files[0]; if (!b) return;
        const id = String.fromCharCode(...new Uint8Array(await b.slice(0, 4).arrayBuffer()));
        if (id !== 'IWAD') { bad.textContent = 'That is not a Doom data file (IWAD).'; return; }
        if (b.size > 5e6) { bad.textContent = 'That one does not fit in the router\'s memory. Use doom1.wad from the shareware version (4 MB).'; return; }
        const c = new Blob([await b.arrayBuffer()]); WAD.set(c); run(c);
      };
      box.replaceChildren(h('div', { class: 'pad' }, h('h2', {}, 'Doom needs its data file'), h('p', {}, 'Choose ', h('b', {}, 'doom1.wad'), ' from the free shareware version. This browser remembers it, so you only do this once.'), f, bad, h('p', {}, h('a', { href: 'https://doomwiki.org/wiki/DOOM1.WAD', target: '_blank', rel: 'noreferrer' }, 'Where to find it')))); note.textContent = 'Waiting for doom1.wad';
    };
    w.onfocus = () => (box.contains(cv) ? cv : box.querySelector('input,button'))?.focus({ preventScroll: true });
    WAD.get().then(b => over || (b ? run(b) : choose()));
    return w;
  });
}
function about() {
  return open1('about', () => {
    const p = h('div', { class: 'pad', style: 'text-align:center;user-select:text;-webkit-user-select:text' }), ic = icon('puppy', ''); ic.setAttribute('width', 96); ic.setAttribute('height', 96);
    const w = new Win({ title: 'About', icon: 'puppy', app: 'about', w: 320, h: 310, body: p, fixed: true });
    p.append(ic, h('h2', { style: 'margin:6px 0' }, 'PuppyRouter'));
    get('stat').then(s => p.append(h('p', {}, s.ver.replace('PuppyRouter ', 'Version '), h('br'), `Linux ${s.kernel}`, h('br'), `${kb(s.mem[0] * 1024)} memory, ${kb(s.fs[0] * 1024)} storage`, h('br'), `Up ${dur(s.up)}`), h('p', {}, 'A very small Unix computer that happens to be a router.'))).catch(() => { }); return w;
  });
}

/* ---------- desktop ---------- */
const APPS = [['Terminal', 'term', () => terminal()], ['Files', 'files', () => files()], ['Editor', 'edit', guard(() => editor())], ['System monitor', 'mon', monitor], ['Programs', 'apps', programs], ['Lights', 'lights', lights], ['Doom', 'doom', doom], ['Settings', 'prefs', () => settings()]];
async function rootMenu(x, y) {
  let progs = []; const m = l => popup(x, y, 'PuppyRouter', [
    ['Applications', APPS.map(a => [a[0], a[2]])], ['Programs', l.length ? l.map(([p, t]) => [t.split(' - ')[0], () => terminal(p)]) : [['Loading…']]],
    ['Workspaces', prefs.ws.map((n, i) => [(i === ws ? '• ' : '   ') + n, () => goto(i)])], ['Background', BGS.map((b, i) => [b[0], () => { setBg(i); savePrefs(); }])],
    ['About', about], ['Session', [['Log out', guard(async () => { await post('logout'); location.reload(); })], ['Restart…', () => power('reboot')], ['Shut down…', () => power('poweroff')]]]]);
  const el = m([]); try { progs = await get('apps'); } catch { return; } if (menus[0] === el) m(progs.sort((a, b) => a[1].localeCompare(b[1])));
}
desk.addEventListener('contextmenu', e => { if (e.target === desk || e.target.id === 'mini') { e.preventDefault(); rootMenu(e.clientX, e.clientY); } });
addEventListener('beforeunload', e => { if (wins.some(w => w.title.endsWith(' *') || w.app === 'doom')) e.preventDefault(); });

let started;
async function start() {
  if (started) { tick(); return; } started = true;
  try { Object.assign(prefs, JSON.parse(await text('get?p=' + q(PREF)))); } catch { }
  setBg(prefs.bg);
  const tile = (n, i, f, app) => h('button', { class: 'tile', title: n, 'aria-label': n, 'data-app': app, onclick: f }, icon(i));
  const dock = h('div', { id: 'dock' }, h('button', { class: 'tile', title: 'Menu', 'aria-label': 'Menu', onclick: e => { const r = e.currentTarget.getBoundingClientRect(); rootMenu(r.left - 152, r.top); } }, icon('puppy')),
    tile('Terminal', 'term', () => terminal(), 'term'), tile('Files', 'files', () => open1('files', () => files()), 'files'), tile('Editor', 'edit', guard(() => editor()), 'edit'), tile('Programs', 'apps', programs, 'progs'), tile('Settings', 'prefs', () => settings(), 'prefs'),
    h('button', { class: 'tile', title: 'System monitor', 'aria-label': 'System monitor', 'data-app': 'mon', onclick: monitor }, h('span', { class: 'lcd' }, h('canvas', { id: 'cpu', style: 'width:100%;height:36px;display:block' }), h('span', { id: 'net' }, '…'))),
    h('div', { class: 'tile' }, h('span', { class: 'lcd', id: 'clock' })));
  const clip = h('div', { id: 'clip', class: 'tile' }, h('b'), h('u'), h('button', { 'aria-label': 'Previous workspace', onclick: () => goto(ws - 1) }, '◂'), h('button', { 'aria-label': 'Next workspace', onclick: () => goto(ws + 1) }, '▸'));
  desk.append(clip, h('div', { id: 'mini' }), dock);
  goto(0); clock(); tick(); setInterval(tick, 2000); setInterval(clock, 10000);
  document.addEventListener('visibilitychange', tick);
  terminal();
}
api('stat').then(start, () => { });
