import { meta, postings, type DocMeta, type Kind } from './data';
import { tokenize } from './tokenize';

export interface Filters {
  kinds?: Kind[];
  api?: string;
  provider?: string;
  feature?: string;
}

export interface Hit {
  doc: DocMeta;
  score: number;
}

// Prefer runnable code and curated material over unit-test excerpts and old release notes.
const PRIOR: Record<Kind, number> = {
  example: 1.25,
  'porting-pair': 1.25,
  'library-example': 1.15,
  api: 1.1,
  doc: 1.1,
  benchmarking: 1.0,
  test: 0.75,
  changelog: 0.55,
};

const K1 = 1.2;
const B = 0.75;

export function matches(d: DocMeta, f: Filters): boolean {
  if (f.kinds?.length && !f.kinds.includes(d.kind)) return false;
  if (f.api && !d.apis.includes(f.api)) return false;
  if (f.provider && !d.providers.includes(f.provider.toLowerCase())) return false;
  if (f.feature) {
    const want = f.feature.toLowerCase();
    if (!d.features.some((x) => x.toLowerCase().includes(want))) return false;
  }
  return true;
}

// Everyday phrasing -> the TornadoVM names the documents use.
const EXPANSIONS: [RegExp, string][] = [
  [/\b(keep|stay|reuse|resident|persist\w*)\b.*\b(gpu|device)\b|\b(gpu|device)\b.*\b(between|across)\b.*\b(graphs?|runs?|calls?)\b/i, 'persistOnDevice consumeFromDevice'],
  [/\bthread (id|index)|global id|work.?item/i, 'KernelContext globalIdx'],
  [/\bshared memory\b/i, 'local memory localBarrier'],
  [/\btensor cores?\b/i, 'MMA TileContext'],
  [/\bwarm.?up\b|first (run|iteration|call) (is )?slow|\bjit\b/i, 'withWarmUpIterations withPreCompilation'],
  [/\b(print|see|show|dump)\b.*\b(kernel|generated|opencl c|cuda c|ptx|msl)\b/i, 'withPrintKernel printKernel'],
  [/\b(amd|rocm|radeon)\b/i, 'hip'],
  [/\b(apple|macbook|m[1-5])\b/i, 'metal mlx'],
  [/\bout of memory\b|\bgpu memory\b|\bdevice memory\b/i, 'withMemoryLimit freeDeviceMemory'],
  [/\bmulti(ple)?[ -]?gpus?\b/i, 'multi device withDevice nccl'],
  [/\bwhich (gpu|device)\b|\bselect\w* (a |the )?(gpu|device)\b/i, 'withDevice TornadoDeviceMap getDevice'],
  [/\b(timing|measure|benchmark\w*)\b/i, 'withProfiler profiler benchmark'],
];

export function expand(query: string): string {
  let q = query;
  for (const [re, add] of EXPANSIONS) if (re.test(query)) q += ' ' + add;
  return q;
}

export function search(query: string, filters: Filters = {}, limit = 10): Hit[] {
  const terms = [...new Set(tokenize(expand(query)))];
  const { N, avgdl, lengths } = postings;
  const scores = new Map<number, number>();
  for (const t of terms) {
    const p = postings.terms[t];
    if (!p) continue;
    const df = p.length / 2;
    const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
    for (let i = 0; i < p.length; i += 2) {
      const doc = p[i];
      const tf = p[i + 1];
      const s = (idf * tf * (K1 + 1)) / (tf + K1 * (1 - B + (B * lengths[doc]) / avgdl));
      scores.set(doc, (scores.get(doc) ?? 0) + s);
    }
  }
  // Identifiers typed by the user (TornadoExecutionPlan, withCUDAGraph) are strong evidence in a title.
  const idents = (query.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []).filter((w) => /[a-z][A-Z]|^[A-Z][a-z]+[A-Z]/.test(w)).map((w) => w.toLowerCase());
  const hits: Hit[] = [];
  if (terms.length === 0) {
    for (const d of meta) if (matches(d, filters)) hits.push({ doc: d, score: PRIOR[d.kind] });
  } else {
    for (const [n, s] of scores) {
      const d = meta[n];
      if (!matches(d, filters)) continue;
      let score = s * PRIOR[d.kind];
      const title = d.title.toLowerCase();
      for (const w of idents) if (title.includes(w)) score *= 1.3;
      hits.push({ doc: d, score });
    }
  }
  hits.sort((a, b) => b.score - a.score || a.doc.title.localeCompare(b.doc.title));
  return hits.slice(0, limit);
}
