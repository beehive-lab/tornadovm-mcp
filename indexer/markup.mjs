// Splits reStructuredText and Markdown documents into heading-sized sections.

const RST_UNDERLINE = /^([=\-~^*#"'`+:_.])\1{2,}\s*$/;

export function slug(s) {
  return s
    .toLowerCase()
    .replace(/[`*_:]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80);
}

/**
 * Returns [{ title, path: [h1, h2, ...], level, text }]. Sections shorter than `minChars` are
 * merged into the one before, so a page does not split into tiny fragments.
 */
export function splitRst(src, minChars = 500) {
  const lines = src.split('\n');
  const levels = []; // underline styles in order of first use
  const heads = [];
  for (let i = 0; i < lines.length - 1; i++) {
    const t = lines[i].trim();
    const u = lines[i + 1];
    if (!t || !RST_UNDERLINE.test(u) || u.trim().length < Math.min(t.length, 3)) continue;
    if (RST_UNDERLINE.test(lines[i])) continue; // an underline line itself
    const over = i > 0 && RST_UNDERLINE.test(lines[i - 1]) && lines[i - 1].trim()[0] === u.trim()[0];
    const style = (over ? 'o' : 'u') + u.trim()[0];
    if (!levels.includes(style)) levels.push(style);
    heads.push({ line: over ? i - 1 : i, title: t, level: levels.indexOf(style), bodyStart: i + 2 });
  }
  return toSections(lines, heads, minChars, (h) => h.bodyStart);
}

export function splitMarkdown(src, minChars = 500) {
  const lines = src.split('\n');
  const heads = [];
  let fence = false;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(```|~~~)/.test(lines[i])) fence = !fence;
    if (fence) continue;
    const m = lines[i].match(/^(#{1,4})\s+(.+?)\s*#*\s*$/);
    if (m) heads.push({ line: i, title: m[2], level: m[1].length - 1, bodyStart: i + 1 });
  }
  return toSections(lines, heads, minChars, (h) => h.bodyStart);
}

function toSections(lines, heads, minChars, bodyStart) {
  const sections = [];
  const stack = [];
  if (heads.length === 0) return [{ title: '', path: [], level: 0, line: 1, text: lines.join('\n').trim() }];
  const pre = lines.slice(0, heads[0].line).join('\n').trim();
  for (let k = 0; k < heads.length; k++) {
    const h = heads[k];
    const end = k + 1 < heads.length ? heads[k + 1].line : lines.length;
    stack.length = h.level;
    stack[h.level] = h.title;
    const text = lines.slice(bodyStart(h), end).join('\n').trim();
    sections.push({ title: h.title, path: stack.filter(Boolean).slice(), level: h.level, line: h.line + 1, text });
  }
  if (pre && sections.length) sections[0].text = pre + '\n\n' + sections[0].text;
  // Merge short sections into the previous one, keeping their heading inline.
  const merged = [];
  for (const s of sections) {
    const prev = merged[merged.length - 1];
    if (prev && s.text.length < minChars && s.level > 0 && prev.text.length < 6000) {
      prev.text += `\n\n${'#'.repeat(Math.min(s.level + 1, 6))} ${s.title}\n\n${s.text}`;
    } else {
      merged.push({ ...s });
    }
  }
  return merged.filter((s) => s.text.length > 40 || s.title);
}

/** Drops RST directives that carry no text for a reader (images, anchors, toctrees). */
export function cleanRst(text) {
  return text
    .replace(/^\.\. _[^:]+:\s*$/gm, '')
    .replace(/^\.\. (image|figure|toctree|raw|only|meta|highlight)::[^\n]*(\n(?:[ \t]+[^\n]*|\s*))*?(?=\n\S|$)/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
