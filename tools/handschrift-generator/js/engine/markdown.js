// Splits plain text / light Markdown into layout blocks.
// ('h', level, text) ('label', text) ('li', level, marker, text) ('p', text, continuation) ('gap') ('rule')

const HEAD = /^(#{1,6})\s+(.*?)\s*#*$/;
const BUL = /^(\s*)([-*•–+])\s+(.*)$/;
const NUM = /^(\s*)(\d{1,3}|[a-zA-Z])([.)])\s+(.*)$/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;

export function clean(s) {
  return s
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(^|[^\w*])[*_](\S(?:.*?\S)?)[*_](?![\w*])/g, '$1$2')
    .replace(/`/g, '')
    .replace(/->/g, '→').replace(/=>/g, '→')
    .replace(/ /g, ' ')
    .trim();
}

export function parse(text) {
  const out = [];
  let inPara = false;
  const lines = text.replace(/\r/g, '').replace(/\t/g, '    ').split('\n');
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '');
    if (!line.trim()) { out.push(['gap']); inPara = false; continue; }
    let m = HEAD.exec(line.trim());
    if (m && m[2]) { out.push(['h', m[1].length, clean(m[2])]); inPara = false; continue; }
    if (RULE.test(line)) { out.push(['rule']); inPara = false; continue; }
    m = BUL.exec(line);
    if (m && m[3].trim()) { out.push(['li', Math.min(Math.floor(m[1].length / 2), 4), '-', clean(m[3])]); inPara = false; continue; }
    m = NUM.exec(line);
    if (m && m[4].trim()) { out.push(['li', Math.min(Math.floor(m[1].length / 2), 4), m[2] + m[3], clean(m[4])]); inPara = false; continue; }
    const st = line.trim();
    const boldOnly = /^(\*\*|__)(.+)\1:?$/.test(st);
    const t = clean(st);
    if (boldOnly || (t.endsWith(':') && t.split(/\s+/).length <= 6 && !inPara)) { out.push(['label', t]); inPara = false; continue; }
    out.push(['p', t, inPara]);
    inPara = true;
  }
  return out;
}

export function titleFrom(text) {
  const first = text.trim().split('\n')[0] || '';
  return clean(first.replace(/^#+\s*/, '')).slice(0, 60) || 'Handschrift';
}
