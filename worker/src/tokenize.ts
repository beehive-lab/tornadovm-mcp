// Shared by the indexer (Node, which strips the types) and the worker, so documents and queries
// are tokenized the same way. Keep it to erasable TypeScript syntax.

const STOP = new Set(
  (
    'a an and are as at be but by for from has have how i if in into is it its of on or ' +
    'that the this to was what when where which with you your can do does use using used ' +
    'we our not no so then than there these those will would should could my me get set new ' +
    'public private protected static final void return import package class int float double ' +
    'long boolean true false null'
  ).split(' '),
);

// Splits camelCase and acronym runs: "withCUDAGraph" -> with, cuda, graph.
function splitIdentifier(word: string): string[] {
  return word
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/\s+/)
    .filter(Boolean);
}

// Light stemming, enough to match "kernels" with "kernel" and "transfers" with "transfer".
function stem(t: string): string {
  if (t.length > 5 && t.endsWith('ies')) return t.slice(0, -3) + 'y';
  if (t.length > 4 && t.endsWith('es') && /(ss|sh|ch|x)es$/.test(t)) return t.slice(0, -2);
  if (t.length > 3 && t.endsWith('s') && !t.endsWith('ss') && !t.endsWith('us')) return t.slice(0, -1);
  return t;
}

export function tokenize(text: string): string[] {
  const out: string[] = [];
  const words = text.match(/[A-Za-z][A-Za-z0-9_]*|[0-9]+[A-Za-z]*/g) ?? [];
  for (const w of words) {
    const lower = w.toLowerCase();
    const parts = splitIdentifier(w.replace(/_/g, ' ')).map((p) => p.toLowerCase());
    // The whole identifier counts too, so "kernelcontext" and "KernelContext" both match.
    if (parts.length > 1 && lower.length <= 40) out.push(lower.replace(/_/g, ''));
    for (const p of parts) {
      if (p.length < 2 || STOP.has(p)) continue;
      if (/^[0-9]+$/.test(p) && p.length > 4) continue;
      out.push(stem(p));
    }
  }
  return out;
}
