// The index written by `npm run index` (data/bundle.mjs), with types.
// @ts-ignore - generated module, not type-checked
import * as bundle from '../../data/bundle.mjs';

export type Kind = 'example' | 'library-example' | 'test' | 'api' | 'doc' | 'changelog' | 'porting-pair' | 'benchmarking';

export interface DocMeta {
  id: string;
  kind: Kind;
  title: string;
  summary: string;
  url: string | null;
  docsUrl?: string;
  apis: string[];
  features: string[];
  providers: string[];
  run: string[];
  source: string;
  chars: number;
  n: number;
}

export interface Doc extends DocMeta {
  language: 'java' | 'markdown' | 'rst';
  path: string;
  text: string;
}

export interface Postings {
  N: number;
  avgdl: number;
  lengths: number[];
  terms: Record<string, number[]>;
}

export interface Manifest {
  tornadovmVersion: string;
  tornadovm: { ref: string; commit: string };
  benchmarkSuite: { ref: string; commit: string } | null;
  builtAt: string;
  documents: number;
  byKind: Record<string, number>;
  byApi: Record<string, number>;
  providers: string[];
  install: {
    jdkFamilies: Record<string, string>;
    targets: { os: string; arch: string; backend: string; zip: string; sdkman: boolean; devices: string }[];
    mavenDrivers: Record<string, string>;
    notes: string[];
  };
}

export const meta: DocMeta[] = bundle.meta;
export const postings: Postings = bundle.postings;
export const manifest: Manifest = bundle.manifest;
export const byId = new Map(meta.map((d) => [d.id, d]));
