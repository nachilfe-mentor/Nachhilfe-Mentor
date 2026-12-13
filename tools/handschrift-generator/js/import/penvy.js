// Import of a Penvy data export (penvy-my-data.json, field ownHandwriting) into the Hand format.
// Penvy strokes: [marker, x0, y0, cx, cy, x, y, cx, cy, x, y, ...] (quadratic beziers), y down.

const NON_DESC = 'acemnorsuvwx';

function expand(s) {
  const a = s.slice(1);
  const out = [a[0], a[1]];
  for (let i = 2; i + 3 < a.length; i += 4) {
    const cx = a[i], cy = a[i + 1], x = a[i + 2], y = a[i + 3];
    const x0 = out[out.length - 2], y0 = out[out.length - 1];
    for (let k = 1; k <= 5; k++) {
      const t = k / 5, m = 1 - t;
      out.push(m * m * x0 + 2 * m * t * cx + t * t * x, m * m * y0 + 2 * m * t * cy + t * t * y);
    }
  }
  return out;
}

const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)] ?? 0; };

export function importPenvy(json) {
  const data = typeof json === 'string' ? JSON.parse(json) : json;
  const oh = data && (data.ownHandwriting || data);
  if (!oh || !oh.units || typeof oh.units !== 'object') {
    throw new Error('Das ist keine Penvy-Datei mit eigener Handschrift (Feld „ownHandwriting“ fehlt).');
  }
  const units = {};
  for (const [k, vars] of Object.entries(oh.units)) {
    if (!Array.isArray(vars)) continue;
    units[k] = vars.map((v) => (v.strokes || []).filter((s) => Array.isArray(s) && s.length >= 3).map(expand)).filter((st) => st.length);
  }
  const bottoms = [], heights = [];
  for (const c of NON_DESC) for (const st of units[c] || []) {
    let y0 = Infinity, y1 = -Infinity;
    for (const s of st) for (let i = 1; i < s.length; i += 2) { y0 = Math.min(y0, s[i]); y1 = Math.max(y1, s[i]); }
    bottoms.push(y1); heights.push(y1 - y0);
  }
  if (!bottoms.length) throw new Error('In der Penvy-Datei fehlen Kleinbuchstaben, daraus lässt sich keine Schrift bauen.');
  const base = median(bottoms), xh = median(heights) || 1, f = 100 / xh;
  const glyphs = {};
  for (const [k, list] of Object.entries(units)) {
    if ([...k].length !== 1) continue; // pairs (ligatures) are not used
    glyphs[k] = list.map((st) => {
      let x0 = Infinity, x1 = -Infinity;
      for (const s of st) for (let i = 0; i < s.length; i += 2) { x0 = Math.min(x0, s[i]); x1 = Math.max(x1, s[i]); }
      const strokes = st.map((s) => s.map((v, i) => Math.round((i % 2 ? (v - base) * f : (v - x0) * f) * 10) / 10));
      return { adv: Math.round((x1 - x0) * f + 14), strokes };
    });
  }
  return { format: 'nm-handschrift', version: 1, name: 'Aus Penvy', source: 'penvy', style: 'print', glyphs };
}
