// Small geometry helpers. Strokes are flat arrays [x0,y0,x1,y1,...].

export function bbox(strokes) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of strokes) for (let i = 0; i < s.length; i += 2) {
    const x = s[i], y = s[i + 1];
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  if (x0 === Infinity) return { x0: 0, y0: 0, x1: 0, y1: 0, w: 0, h: 0 };
  return { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0 };
}

export function mapStrokes(strokes, f) {
  return strokes.map((s) => {
    const o = new Array(s.length);
    for (let i = 0; i < s.length; i += 2) { const p = f(s[i], s[i + 1]); o[i] = p[0]; o[i + 1] = p[1]; }
    return o;
  });
}

export function translate(strokes, dx, dy) {
  return strokes.map((s) => { const o = s.slice(); for (let i = 0; i < o.length; i += 2) { o[i] += dx; o[i + 1] += dy; } return o; });
}

export function strokeLength(s) {
  let L = 0;
  for (let i = 2; i < s.length; i += 2) L += Math.hypot(s[i] - s[i - 2], s[i + 1] - s[i - 1]);
  return L;
}

export function reverse(s) {
  const o = new Array(s.length);
  for (let i = 0, j = s.length - 2; j >= 0; i += 2, j -= 2) { o[i] = s[j]; o[i + 1] = s[j + 1]; }
  return o;
}

// Chaikin corner cutting, endpoints kept.
export function chaikin(s, passes = 1) {
  let p = s;
  for (let k = 0; k < passes; k++) {
    if (p.length < 6) return p;
    const o = [p[0], p[1]];
    for (let i = 0; i < p.length - 2; i += 2) {
      const ax = p[i], ay = p[i + 1], bx = p[i + 2], by = p[i + 3];
      if (i > 0) o.push(0.75 * ax + 0.25 * bx, 0.75 * ay + 0.25 * by);
      if (i < p.length - 4) o.push(0.25 * ax + 0.75 * bx, 0.25 * ay + 0.75 * by);
    }
    o.push(p[p.length - 2], p[p.length - 1]);
    p = o;
  }
  return p;
}

// Ramer-Douglas-Peucker on a flat array.
export function simplify(s, tol) {
  const n = s.length / 2;
  if (n < 3) return s.slice();
  const keep = new Uint8Array(n); keep[0] = keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const x1 = s[2 * a], y1 = s[2 * a + 1], x2 = s[2 * b], y2 = s[2 * b + 1];
    const dx = x2 - x1, dy = y2 - y1, L = Math.hypot(dx, dy);
    let best = 0, idx = -1;
    for (let i = a + 1; i < b; i++) {
      const x0 = s[2 * i], y0 = s[2 * i + 1];
      const d = L > 1e-9 ? Math.abs(dy * x0 - dx * y0 + x2 * y1 - y2 * x1) / L : Math.hypot(x0 - x1, y0 - y1);
      if (d > best) { best = d; idx = i; }
    }
    if (best > tol && idx > 0) { keep[idx] = 1; stack.push([a, idx], [idx, b]); }
  }
  const o = [];
  for (let i = 0; i < n; i++) if (keep[i]) o.push(s[2 * i], s[2 * i + 1]);
  return o;
}

// Cubic bezier sampled into a flat array (without the start point).
export function cubic(p0, c1, c2, p1, n = 12) {
  const o = [];
  for (let k = 1; k <= n; k++) {
    const t = k / n, m = 1 - t;
    const a = m * m * m, b = 3 * m * m * t, c = 3 * m * t * t, d = t * t * t;
    o.push(a * p0[0] + b * c1[0] + c * c2[0] + d * p1[0], a * p0[1] + b * c1[1] + c * c2[1] + d * p1[1]);
  }
  return o;
}

// Joins strokes whose end touches the next stroke's start (pen continues), keeps order.
export function mergeTouching(strokes, eps = 1.5) {
  const out = [];
  for (const s of strokes) {
    if (!s || s.length < 2) continue;
    const prev = out[out.length - 1];
    if (prev && Math.hypot(prev[prev.length - 2] - s[0], prev[prev.length - 1] - s[1]) <= eps) {
      for (let i = 2; i < s.length; i++) prev.push(s[i]);
    } else out.push(s.slice());
  }
  return out;
}
