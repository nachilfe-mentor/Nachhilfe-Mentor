// Seeded randomness and smooth 1-D noise used by the handwriting engine.

export function rng(seed = 1) {
  let a = (seed >>> 0) || 0x9e3779b9;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  let spare = null;
  const gauss = (mu = 0, sd = 1) => {
    if (spare !== null) { const v = spare; spare = null; return mu + sd * v; }
    let u = 0, v = 0;
    while (u === 0) u = next();
    v = next();
    const r = Math.sqrt(-2 * Math.log(u));
    spare = r * Math.sin(2 * Math.PI * v);
    return mu + sd * r * Math.cos(2 * Math.PI * v);
  };
  const uniform = (lo, hi) => lo + (hi - lo) * next();
  const pick = (arr) => arr[Math.floor(next() * arr.length)];
  return { next, gauss, uniform, pick };
}

// Smooth noise: sum of a few random sines, value range about [-1, 1].
export function smoothNoise(r, wavelength = 400, octaves = 3) {
  const parts = [];
  for (let i = 0; i < octaves; i++) {
    const wl = wavelength / Math.pow(1.9, i);
    parts.push({ k: (2 * Math.PI) / (wl * r.uniform(0.8, 1.25)), ph: r.uniform(0, 6.283), amp: 1 / Math.pow(1.7, i) });
  }
  const norm = parts.reduce((s, p) => s + p.amp, 0);
  return (x) => parts.reduce((s, p) => s + p.amp * Math.sin(p.ph + p.k * x), 0) / norm;
}

export function hashString(s) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h >>> 0;
}
