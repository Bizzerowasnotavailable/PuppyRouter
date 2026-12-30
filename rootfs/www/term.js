// A small xterm-like terminal. SPDX-License-Identifier: MIT
'use strict';
const PAL = (() => {
  const p = ['#1c1c22', '#e0564f', '#6cc36c', '#d9b34a', '#6c8fe0', '#c678c8', '#55b8c4', '#d6d6d6',
    '#6c6c78', '#ff7b72', '#8fe28f', '#ffd75f', '#8fb0ff', '#e6a0e8', '#7fe0ea', '#ffffff'];
  const v = [0, 95, 135, 175, 215, 255];
  for (let i = 0; i < 216; i++) p.push(`rgb(${v[i / 36 | 0]},${v[(i / 6 | 0) % 6]},${v[i % 6]})`);
  for (let i = 0; i < 24; i++) p.push(`rgb(${8 + i * 10},${8 + i * 10},${8 + i * 10})`);
  return p;
})();
const LINES = { j: '┘', k: '┐', l: '┌', m: '└', n: '┼', q: '─', t: '├', u: '┤', v: '┴', w: '┬', x: '│', a: '▒', '`': '◆', f: '°', g: '±', '~': '·' };

class Term {
  // send(string) delivers keystrokes, size(cols, rows) reports resizes
  constructor(el, send, size, title) {
    Object.assign(this, { el, send, size, title });
    el.classList.add('term');
    el.tabIndex = -1;
    this.ta = document.createElement('textarea');
    this.ta.setAttribute('aria-label', 'Terminal input');
    for (const a of ['autocapitalize', 'autocomplete', 'autocorrect']) this.ta.setAttribute(a, 'off');
    this.ta.spellcheck = false;
    el.append(this.ta);
    this.sb = 0;            // scrollback rows currently in the DOM
    this.rowsEl = [];
    this.cols = 80; this.rows = 24;
    this.dec = new TextDecoder();
    this.reset();
    this.keys();
    this.ro = new ResizeObserver(() => this.fit());
    this.ro.observe(el);
  }
  reset() {
    this.scr = this.blank(); this.alt = null;
    this.x = this.y = 0; this.at = 0; this.saved = { x: 0, y: 0, at: 0 };
    this.top = 0; this.bot = this.rows - 1;
    this.wrap = true; this.pend = false; this.show = true; this.app = false; this.brk = false; this.g0 = false; this.ins = false;
    this.st = 0; this.par = ''; this.dirty = new Set(); this.all();
  }
  // cell = [char, attr]; attr = fg+1 | bg+1<<9 | bold<<18 | underline<<19 | inverse<<20 | dim<<21
  line() { const l = []; for (let i = 0; i < this.cols; i++) l.push([' ', this.at & (511 << 9)]); return l; }
  blank() { const s = []; for (let i = 0; i < this.rows; i++) s.push(this.line()); return s; }
  all() { for (let i = 0; i < this.rows; i++) this.dirty.add(i); this.draw(); }

  fit() {
    const m = document.createElement('div'); m.style.cssText = 'position:absolute;visibility:hidden;width:auto';
    m.textContent = 'M'.repeat(50); this.el.append(m);
    const cw = m.getBoundingClientRect().width / 50; m.remove();
    const c = Math.max(10, Math.floor((this.el.clientWidth - 8) / (cw || 8))), r = Math.max(3, Math.floor((this.el.clientHeight - 6) / 17));
    if (!this.el.clientHeight || (c === this.cols && r === this.rows && this.fitted)) return;
    this.fitted = true;
    const fix = s => {
      while (s.length > r) { if (this.y < s.length - 1 && s === this.scr) s.pop(); else { const l = s.shift(); if (s === this.scr) { this.y--; if (!this.alt) this.toScroll(l); } } }
      for (const l of s) { l.length = Math.min(l.length, c); while (l.length < c) l.push([' ', 0]); }
      while (s.length < r) { const l = []; for (let i = 0; i < c; i++) l.push([' ', 0]); s.push(l); }
    };
    this.cols = c; this.rows = r;
    fix(this.scr); if (this.alt) fix(this.alt);
    this.x = Math.min(this.x, c - 1); this.y = Math.max(0, Math.min(this.y, r - 1));
    this.top = 0; this.bot = r - 1; this.pend = false;
    while (this.rowsEl.length > r) this.rowsEl.pop().remove();
    this.all(); this.size(c, r);
  }

  write(bytes) { for (const ch of this.dec.decode(bytes, { stream: true })) this.put(ch); this.draw(); }
  put(ch) {
    const c = ch.codePointAt(0);
    switch (this.st) {
      case 0:
        if (c === 27) this.st = 1;
        else if (c < 32) this.ctl(c);
        else if (c !== 127) this.chr(this.g0 && LINES[ch] || ch);
        break;
      case 1: this.st = 0; this.esc(ch); break;
      case 2:
        if (c >= 64 && c < 127) { this.st = 0; this.csi(ch, this.par); }
        else if (c < 32) c === 27 ? this.st = 1 : this.ctl(c);
        else if (this.par.length < 64) this.par += ch;
        break;
      case 3: // OSC
        if (c === 7) { this.st = 0; this.osc(); } else if (c === 27) this.st = 4; else if (this.par.length < 256) this.par += ch;
        break;
      case 4: this.st = 0; this.osc(); break;
      case 5: this.st = 0; this.g0 = ch === '0'; break;
      case 6: this.st = 0; break;
    }
  }
  osc() { const m = /^[02];(.*)/.exec(this.par); if (m && this.title) this.title(m[1]); }
  ctl(c) {
    if (c === 13) { this.x = 0; this.pend = false; }
    else if (c === 10 || c === 11 || c === 12) this.lf();
    else if (c === 8) { this.move(this.x - 1, this.y); }
    else if (c === 9) this.move(Math.min(this.cols - 1, (this.x | 7) + 1), this.y);
    else if (c === 14) this.g0 = true; else if (c === 15) this.g0 = false;
  }
  chr(ch) {
    if (/\p{M}|\u200d|\ufe0f/u.test(ch)) return;
    if (this.pend && this.wrap) { this.x = 0; this.lf(); }
    this.pend = false;
    const l = this.scr[this.y];
    if (this.ins) { l.splice(this.x, 0, null); l.length = this.cols; }
    l[this.x] = [ch, this.at];
    this.dirty.add(this.y);
    if (this.x === this.cols - 1) this.pend = true; else this.x++;
  }
  move(x, y) {
    this.dirty.add(this.y);
    this.x = Math.max(0, Math.min(this.cols - 1, x)); this.y = Math.max(0, Math.min(this.rows - 1, y));
    this.pend = false; this.dirty.add(this.y);
  }
  lf() { this.dirty.add(this.y); if (this.y === this.bot) this.scroll(1); else if (this.y < this.rows - 1) this.y++; this.pend = false; this.dirty.add(this.y); }
  scroll(n) {
    for (; n > 0; n--) {
      const l = this.scr.splice(this.top, 1)[0];
      if (!this.top && !this.alt) this.toScroll(l);
      this.scr.splice(this.bot, 0, this.line());
    }
    for (; n < 0; n++) { this.scr.splice(this.bot, 1); this.scr.splice(this.top, 0, this.line()); }
    for (let i = this.top; i <= this.bot; i++) this.dirty.add(i);
  }
  toScroll(l) {
    const d = document.createElement('div'); d.innerHTML = this.html(l, -1);
    (this.pendSb ||= []).push(d);
    if (this.pendSb.length > 600) this.pendSb.splice(0, 100);
  }
  esc(ch) {
    if (ch === '[') { this.st = 2; this.par = ''; }
    else if (ch === ']') { this.st = 3; this.par = ''; }
    else if (ch === '(') this.st = 5;
    else if (')*+#%'.includes(ch)) this.st = 6;
    else if (ch === '7') this.saved = { x: this.x, y: this.y, at: this.at };
    else if (ch === '8') { this.move(this.saved.x, this.saved.y); this.at = this.saved.at; }
    else if (ch === 'D') this.lf();
    else if (ch === 'E') { this.x = 0; this.lf(); }
    else if (ch === 'M') { if (this.y === this.top) this.scroll(-1); else this.move(this.x, this.y - 1); }
    else if (ch === 'c') this.reset();
  }
  csi(ch, par) {
    const priv = /^[?>=!]/.test(par) ? par[0] : '', a = par.replace(/^[?>=!]/, '').split(/[;:]/).map(v => parseInt(v, 10) || 0);
    const n = Math.max(1, a[0]), { x, y } = this;
    const fill = (l, f, t) => { for (let i = f; i < t; i++) l[i] = [' ', this.at & (511 << 9)]; };
    if (priv === '?') {
      if (ch !== 'h' && ch !== 'l') return;
      const on = ch === 'h';
      for (const m of a) {
        if (m === 1) this.app = on; else if (m === 7) this.wrap = on; else if (m === 25) { this.show = on; this.dirty.add(y); }
        else if (m === 2004) this.brk = on;
        else if (m === 47 || m === 1047 || m === 1049) {
          if (on && !this.alt) { this.sv = { x, y, at: this.at }; this.alt = this.scr; this.scr = this.blank(); }
          else if (!on && this.alt) { this.scr = this.alt; this.alt = null; Object.assign(this, this.sv); }
          this.top = 0; this.bot = this.rows - 1; this.pend = false; this.all();
        }
      }
      return;
    }
    if (priv) return;
    switch (ch) {
      case 'A': this.move(x, Math.max(y >= this.top ? this.top : 0, y - n)); break;
      case 'B': case 'e': this.move(x, Math.min(y <= this.bot ? this.bot : this.rows, y + n)); break;
      case 'C': case 'a': this.move(x + n, y); break;
      case 'D': this.move(x - n, y); break;
      case 'E': this.move(0, y + n); break;
      case 'F': this.move(0, y - n); break;
      case 'G': case '`': this.move(n - 1, y); break;
      case 'd': this.move(x, n - 1); break;
      case 'H': case 'f': this.move(Math.max(1, a[1] || 1) - 1, n - 1); break;
      case 'J':
        if (a[0] === 0) { fill(this.scr[y], x, this.cols); for (let i = y + 1; i < this.rows; i++) fill(this.scr[i], 0, this.cols); }
        else if (a[0] === 1) { fill(this.scr[y], 0, x + 1); for (let i = 0; i < y; i++) fill(this.scr[i], 0, this.cols); }
        else if (a[0] === 2) for (const l of this.scr) fill(l, 0, this.cols);
        else if (a[0] === 3) { this.pendSb = []; this.clearSb = true; }
        for (let i = 0; i < this.rows; i++) this.dirty.add(i);
        break;
      case 'K': fill(this.scr[y], a[0] ? 0 : x, a[0] === 1 ? x + 1 : this.cols); this.dirty.add(y); break;
      case 'L': case 'M':
        if (y < this.top || y > this.bot) break;
        { const t = this.top; this.top = y; const alt = this.alt; this.alt ||= []; this.scroll(ch === 'M' ? Math.min(n, this.rows) : -Math.min(n, this.rows)); this.alt = alt; this.top = t; }
        break;
      case 'P': this.scr[y].splice(x, n); while (this.scr[y].length < this.cols) this.scr[y].push([' ', 0]); this.dirty.add(y); break;
      case '@': for (let i = 0; i < Math.min(n, this.cols); i++) this.scr[y].splice(x, 0, [' ', 0]); this.scr[y].length = this.cols; this.dirty.add(y); break;
      case 'X': fill(this.scr[y], x, Math.min(this.cols, x + n)); this.dirty.add(y); break;
      case 'S': this.scroll(Math.min(n, this.rows)); break;
      case 'T': this.scroll(-Math.min(n, this.rows)); break;
      case 'm': this.sgr(a); break;
      case 'r': {
        const t = n - 1, b = (a[1] || this.rows) - 1;
        if (t < b && b < this.rows) { this.top = t; this.bot = b; this.move(0, 0); }
        break;
      }
      case 's': this.saved = { x, y, at: this.at }; break;
      case 'u': this.move(this.saved.x, this.saved.y); break;
      case 'h': case 'l': if (a[0] === 4) this.ins = ch === 'h'; break;
      case 'n': if (a[0] === 6) this.send(`\x1b[${y + 1};${x + 1}R`); else if (a[0] === 5) this.send('\x1b[0n'); break;
      case 'c': this.send('\x1b[?6c'); break;
    }
  }
  sgr(a) {
    let t = this.at;
    const fg = v => t = t & ~511 | v + 1, bg = v => t = t & ~(511 << 9) | (v + 1) << 9;
    for (let i = 0; i < a.length; i++) {
      const c = a[i];
      if (c === 0) t = 0;
      else if (c === 1) t |= 1 << 18; else if (c === 2) t |= 1 << 21; else if (c === 4) t |= 1 << 19; else if (c === 7) t |= 1 << 20;
      else if (c === 22) t &= ~(1 << 18 | 1 << 21); else if (c === 24) t &= ~(1 << 19); else if (c === 27) t &= ~(1 << 20);
      else if (c >= 30 && c < 38) fg(c - 30); else if (c >= 90 && c < 98) fg(c - 82); else if (c === 39) t &= ~511;
      else if (c >= 40 && c < 48) bg(c - 40); else if (c >= 100 && c < 108) bg(c - 92); else if (c === 49) t &= ~(511 << 9);
      else if (c === 38 || c === 48) {
        let v = 0;
        if (a[i + 1] === 5) { v = a[i + 2] & 255; i += 2; }
        else if (a[i + 1] === 2) { const q = k => Math.round((a[i + k] & 255) / 51); v = 16 + 36 * q(2) + 6 * q(3) + q(4); i += 4; }
        c === 38 ? fg(v) : bg(v);
      }
    }
    this.at = t;
  }
  css(t) {
    let f = (t & 511) - 1, b = (t >> 9 & 511) - 1, s = '';
    if (t & 1 << 18 && f >= 0 && f < 8) f += 8;
    let F = f < 0 ? '#d6d6d6' : PAL[f], B = b < 0 ? '' : PAL[b];
    if (t & 1 << 20) { [F, B] = [B || '#101014', F]; }
    if (F !== '#d6d6d6') s += `color:${F};`; if (B) s += `background:${B};`;
    if (t & 1 << 18) s += 'font-weight:bold;'; if (t & 1 << 19) s += 'text-decoration:underline;'; if (t & 1 << 21) s += 'opacity:.6;';
    return s;
  }
  html(l, cur) {
    let o = '', run = '', at = null;
    const e = c => c === '<' ? '&lt;' : c === '&' ? '&amp;' : c, end = () => { if (run) { const s = this.css(at); o += s ? `<span style="${s}">${run}</span>` : run; } run = ''; };
    for (let i = 0; i < l.length; i++) {
      const [c, t] = l[i];
      if (i === cur) { end(); o += `<span class="cur" style="${this.css(t)}">${e(c)}</span>`; at = null; continue; }
      if (t !== at) { end(); at = t; }
      run += e(c);
    }
    end();
    return o;
  }
  draw() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      const el = this.el, stick = el.scrollHeight - el.scrollTop - el.clientHeight < 30;
      if (this.clearSb) { while (this.sb > 0) { el.children[1].remove(); this.sb--; } this.clearSb = false; }
      while (this.rowsEl.length < this.rows) { const d = document.createElement('div'); el.append(d); this.rowsEl.push(d); this.dirty.add(this.rowsEl.length - 1); }
      if (this.pendSb?.length) {
        for (const d of this.pendSb) { el.insertBefore(d, this.rowsEl[0]); this.sb++; }
        this.pendSb = [];
        while (this.sb > 600) { el.children[1].remove(); this.sb--; }
      }
      if (this.cy !== undefined) this.dirty.add(this.cy);
      this.dirty.add(this.y); this.cy = this.y;
      for (const r of this.dirty) if (this.scr[r] && this.rowsEl[r]) this.rowsEl[r].innerHTML = this.html(this.scr[r], this.show && r === this.y ? this.x : -1);
      this.dirty.clear();
      this.ta.style.top = this.rowsEl[this.y].offsetTop + 'px';
      if (stick) el.scrollTop = el.scrollHeight;
    });
  }
  keys() {
    const { el, ta } = this, map = { Enter: '\r', Backspace: '\x7f', Tab: '\t', Escape: '\x1b', Delete: '\x1b[3~', Insert: '\x1b[2~', PageUp: '\x1b[5~', PageDown: '\x1b[6~',
      F1: '\x1bOP', F2: '\x1bOQ', F3: '\x1bOR', F4: '\x1bOS', F5: '\x1b[15~', F6: '\x1b[17~', F7: '\x1b[18~', F8: '\x1b[19~', F9: '\x1b[20~', F10: '\x1b[21~' };
    const cur = { ArrowUp: 'A', ArrowDown: 'B', ArrowRight: 'C', ArrowLeft: 'D', Home: 'H', End: 'F' };
    const out = s => { el.scrollTop = el.scrollHeight; this.send(s); };
    el.addEventListener('mouseup', () => { if (getSelection().isCollapsed) ta.focus({ preventScroll: true }); });
    ta.addEventListener('focus', () => el.classList.add('foc'));
    ta.addEventListener('blur', () => el.classList.remove('foc'));
    // typing with text selected: go back to the prompt
    el.addEventListener('keydown', e => {
      const k = e.key;
      if (e.ctrlKey && e.shiftKey && (k === 'C' || k === 'V')) { if (k === 'C') { document.execCommand('copy'); e.preventDefault(); } return; }
      if (e.metaKey || e.isComposing) return;
      if (e.shiftKey && (k === 'PageUp' || k === 'PageDown')) { el.scrollTop += (k === 'PageUp' ? -1 : 1) * el.clientHeight * .9; e.preventDefault(); return; }
      let s;
      if (cur[k]) s = e.ctrlKey ? `\x1b[1;5${cur[k]}` : (this.app ? '\x1bO' : '\x1b[') + cur[k];
      else if (map[k]) s = map[k];
      else if (e.ctrlKey && !e.altKey && k.length === 1) {
        const c = k.toUpperCase().charCodeAt(0);
        if (k === 'c' && !getSelection().isCollapsed && el.contains(getSelection().anchorNode)) return;
        if (k === 'v') return;
        if (c >= 64 && c < 96) s = String.fromCharCode(c - 64); else if (k === ' ') s = '\0'; else if (k === '/') s = '\x1f';
      } else if (e.altKey && !e.ctrlKey && k.length === 1) s = '\x1b' + k;
      if (s === undefined) { if (k.length === 1) ta.focus({ preventScroll: true }); return; }
      e.preventDefault(); e.stopPropagation(); out(s);
    });
    ta.addEventListener('input', e => { if (e.isComposing) return; if (ta.value) out(ta.value.replace(/\n/g, '\r')); ta.value = ''; });
    ta.addEventListener('compositionend', () => { if (ta.value) out(ta.value); ta.value = ''; });
    el.addEventListener('paste', e => {
      e.preventDefault();
      const t = (e.clipboardData.getData('text') || '').replace(/\r?\n/g, '\r');
      out(this.brk ? `\x1b[200~${t}\x1b[201~` : t);
    });
  }
  focus() { this.ta.focus({ preventScroll: true }); }
  close() { this.ro.disconnect(); }
}
