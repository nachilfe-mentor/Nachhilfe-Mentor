// Drawing pad with writing guides. Captures pen strokes in Hand units
// (baseline y=0, x-height line y=-100, y down). Apple Pencil, mouse and finger supported.

import { simplify } from '../engine/geom.js';

export const GUIDE = { asc: 0.14, xh: 0.40, base: 0.68, desc: 0.90 }; // fractions of pad height

export class DrawPad {
  constructor(canvas, { onChange } = {}) {
    this.cv = canvas;
    this.g = canvas.getContext('2d');
    this.strokes = [];      // in Hand units
    this.cur = null;
    this.penSeen = false;
    this.onChange = onChange || (() => {});
    this.ghost = null;
    this._bind();
    this.resize();
    new ResizeObserver(() => this.resize()).observe(canvas);
  }

  get unit() { return (this.h * (GUIDE.base - GUIDE.xh)) / 100; } // px per Hand unit
  get x0() { return this.w * 0.18; }
  get y0() { return this.h * GUIDE.base; }

  toHand(px, py) { return [(px - this.x0) / this.unit, (py - this.y0) / this.unit]; }
  toPx(x, y) { return [this.x0 + x * this.unit, this.y0 + y * this.unit]; }

  resize() {
    const r = this.cv.getBoundingClientRect();
    if (!r.width) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    this.w = r.width; this.h = r.height;
    this.cv.width = Math.round(r.width * dpr); this.cv.height = Math.round(r.height * dpr);
    this.g.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.draw();
  }

  _bind() {
    const cv = this.cv;
    cv.style.touchAction = 'none';
    const pos = (e) => { const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    cv.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'pen') this.penSeen = true;
      if (this.penSeen && e.pointerType === 'touch') return; // palm rejection once a pencil was used
      if (e.button > 0) return;
      e.preventDefault();
      cv.setPointerCapture(e.pointerId);
      this.cur = { id: e.pointerId, pts: [pos(e)] };
      this.draw();
    });
    cv.addEventListener('pointermove', (e) => {
      if (!this.cur || e.pointerId !== this.cur.id) return;
      const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
      for (const ev of evs.length ? evs : [e]) this.cur.pts.push(pos(ev));
      this.draw();
    });
    const end = (e) => {
      if (!this.cur || e.pointerId !== this.cur.id) return;
      const pts = this.cur.pts;
      this.cur = null;
      const flat = [];
      for (const [px, py] of pts) { const [x, y] = this.toHand(px, py); flat.push(x, y); }
      if (flat.length === 2) flat.push(flat[0] + 2, flat[1] + 1); // a tap becomes a dot
      let s = simplify(flat, 0.7);
      s = s.map((v) => Math.round(v * 10) / 10);
      this.strokes.push(s);
      this.draw();
      this.onChange(this.strokes);
    };
    cv.addEventListener('pointerup', end);
    cv.addEventListener('pointercancel', end);
  }

  clear() { this.strokes = []; this.draw(); this.onChange(this.strokes); }
  undo() { this.strokes.pop(); this.draw(); this.onChange(this.strokes); }
  load(strokes) { this.strokes = (strokes || []).map((s) => s.slice()); this.draw(); }

  draw() {
    const g = this.g, w = this.w, h = this.h;
    if (!w) return;
    g.clearRect(0, 0, w, h);
    const line = (fy, col, dash, lw = 1) => {
      g.save(); g.strokeStyle = col; g.lineWidth = lw; g.setLineDash(dash);
      g.beginPath(); g.moveTo(0, h * fy); g.lineTo(w, h * fy); g.stroke(); g.restore();
    };
    g.fillStyle = 'rgba(79,172,254,0.06)';
    g.fillRect(0, h * GUIDE.xh, w, h * (GUIDE.base - GUIDE.xh));
    line(GUIDE.asc, 'rgba(120,130,150,0.45)', [6, 6]);
    line(GUIDE.xh, 'rgba(79,172,254,0.7)', [8, 5]);
    line(GUIDE.base, 'rgba(30,41,59,0.75)', [], 1.6);
    line(GUIDE.desc, 'rgba(120,130,150,0.45)', [6, 6]);
    if (this.ghost) {
      g.save(); g.globalAlpha = 0.25; g.strokeStyle = '#64748b'; g.lineWidth = 2; g.lineCap = 'round'; g.lineJoin = 'round';
      for (const s of this.ghost) this._path(s), g.stroke();
      g.restore();
    }
    g.strokeStyle = '#0f172a'; g.lineWidth = 3.2; g.lineCap = 'round'; g.lineJoin = 'round';
    for (const s of this.strokes) { this._path(s); g.stroke(); }
    if (this.cur) {
      g.beginPath();
      this.cur.pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
      if (this.cur.pts.length === 1) g.lineTo(this.cur.pts[0][0] + 0.1, this.cur.pts[0][1]);
      g.stroke();
    }
  }

  _path(s) {
    const g = this.g;
    g.beginPath();
    for (let i = 0; i < s.length; i += 2) { const [x, y] = this.toPx(s[i], s[i + 1]); if (i) g.lineTo(x, y); else g.moveTo(x, y); }
    if (s.length === 2) { const [x, y] = this.toPx(s[0], s[1]); g.lineTo(x + 0.1, y); }
  }
}

export const CHARSETS = {
  quick: { name: 'Schnell', hint: 'Kleinbuchstaben und Satzzeichen, etwa 3 Minuten', chars: [...'abcdefghijklmnopqrstuvwxyzäöüß.,!?-:'] },
  full: {
    name: 'Vollständig', hint: 'Mit Großbuchstaben, Zahlen und zweiten Varianten, etwa 8 Minuten',
    chars: [...'abcdefghijklmnopqrstuvwxyzäöüß', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÜ', ...'0123456789', ...'.,!?-:;()"+=/→', ...'eanirstdhlumcgo'],
  },
};
