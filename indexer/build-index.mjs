#!/usr/bin/env node
// Builds the TornadoVM knowledge index from a TornadoVM release tag and the benchmark suite.
//
//   node indexer/build-index.mjs --tornadovm ../TornadoVM --tag v8.2.0 \
//        --benchmarks ../tornadovm-benchmark-suite --benchmarks-ref origin/main --out data
//
// Files are read from the git refs (git show), never from the working trees.
// Output:
//   data/meta.json      search metadata for every document (bundled into the worker)
//   data/postings.json  BM25 postings (bundled into the worker)
//   data/assets/d/<n>.json  full text of document n (served to the worker as static assets)
//   data/assets/manifest.json  counts, versions and sources

import { mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { join, resolve, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { GitTree } from './git.mjs';
import {
  analyse,
  classJavadoc,
  extractMethods,
  firstSentence,
  imports,
  javadocText,
  packageName,
  referencedMethodNames,
  runCommands,
  stripLicense,
  typeName,
  PROVIDER_NAMES,
} from './java.mjs';
import { cleanRst, slug, splitMarkdown, splitRst } from './markup.mjs';
import { tokenize } from '../worker/src/tokenize.ts';

const here = dirname(fileURLToPath(import.meta.url));
const { values: args } = parseArgs({
  options: {
    tornadovm: { type: 'string', default: resolve(here, '../../TornadoVM') },
    tag: { type: 'string' },
    benchmarks: { type: 'string', default: resolve(here, '../../tornadovm-benchmark-suite') },
    'benchmarks-ref': { type: 'string', default: 'origin/main' },
    'no-benchmarks': { type: 'boolean', default: false },
    out: { type: 'string', default: resolve(here, '../data') },
  },
});

const tvm = new GitTree(resolve(args.tornadovm), args.tag ?? latestTag(resolve(args.tornadovm)));
const VERSION = tvm.ref.replace(/^v/, '');
const GH = `https://github.com/beehive-lab/TornadoVM/blob/${tvm.ref}`;
const DOCS = 'https://tornadovm.readthedocs.io/en/latest';
const install = JSON.parse(readFileSync(join(here, '../config/install.json'), 'utf8'));

function latestTag() {
  throw new Error('Pass --tag (for example --tag v8.2.0)');
}

/** @type {Array<any>} */
const docs = [];
const ids = new Set();
function add(doc) {
  if (ids.has(doc.id)) {
    let k = 2;
    while (ids.has(`${doc.id}~${k}`)) k++;
    doc.id = `${doc.id}~${k}`;
  }
  ids.add(doc.id);
  doc.summary = doc.summary ? firstSentence(doc.summary, 320) : '';
  doc.apis ??= [];
  doc.features ??= [];
  doc.providers ??= [];
  doc.run ??= [];
  docs.push(doc);
}

// ---------------------------------------------------------------------------------------------
// 1. Examples (tornado-examples)
const EXAMPLES = 'tornado-examples/src/main/java/uk/ac/manchester/tornado/examples/';
for (const path of tvm.list(EXAMPLES, '.java')) {
  const raw = tvm.read(path);
  const src = stripLicense(raw);
  const cls = typeName(src, basename(path, '.java'));
  const sub = path.slice(EXAMPLES.length).split('/').slice(0, -1).join('/');
  const jd = classJavadoc(src).replace(/How to run\??:?[\s\S]*$/i, '').trim();
  const a = analyse(src);
  if (!a.apis.length) continue; // helpers with no TornadoVM code (e.g. utils)
  const fqcn = `${packageName(src)}.${cls}`;
  let run = runCommands(raw);
  if (!run.length && /static void main\s*\(/.test(src)) run = [`tornado -m tornado.examples/${fqcn}`];
  add({
    id: `example/${sub ? sub + '/' : ''}${cls}`,
    kind: 'example',
    title: `${cls} (example${sub ? `, ${sub}` : ''})`,
    summary: jd || `TornadoVM example ${cls} in the ${sub || 'root'} examples package.`,
    text: src,
    language: 'java',
    url: `${GH}/${path}`,
    path,
    ...a,
    run,
  });
}

// ---------------------------------------------------------------------------------------------
// 2. Library-task programs shipped with the native-library modules (tests/benchmarks/examples)
for (const path of tvm.list('tornado-native-libs/', '.java')) {
  if (!/\/src\/main\/java\/.*\/(tests|examples?)\/[^/]+\.java$/.test(path)) continue;
  const raw = tvm.read(path);
  const src = stripLicense(raw);
  const a = analyse(src);
  if (!a.apis.includes('hybrid') && !a.apis.includes('core')) continue;
  const mod = path.split('/')[1].replace(/^tornado-/, '');
  const cls = typeName(src, basename(path, '.java'));
  const jd = classJavadoc(src).replace(/How to run\??:?[\s\S]*$/i, '').trim();
  if (!a.providers.length && PROVIDER_NAMES[mod]) a.providers.push(mod);
  add({
    id: `library-example/${mod}/${cls}`,
    kind: 'library-example',
    title: `${cls} (${PROVIDER_NAMES[mod] ?? mod} library task program)`,
    summary: jd || `Program that calls ${PROVIDER_NAMES[mod] ?? mod} from a TornadoVM TaskGraph.`,
    text: src,
    language: 'java',
    url: `${GH}/${path}`,
    path,
    ...a,
    run: runCommands(raw),
  });
}

// ---------------------------------------------------------------------------------------------
// 3. Unit tests, one document per @Test method with the kernels it uses
const UNIT = 'tornado-unittests/src/main/java/uk/ac/manchester/tornado/unittests/';
const SKIP_UNIT_DIRS = new Set(['common', 'fails', 'fuzz', 'tools', 'temporary', 'virtual', 'vm', 'slam', 'neurocom']);
for (const path of tvm.list(UNIT, '.java')) {
  const rel = path.slice(UNIT.length);
  const dir = rel.includes('/') ? rel.split('/')[0] : '';
  if (SKIP_UNIT_DIRS.has(dir)) continue;
  const src = stripLicense(tvm.read(path));
  const cls = typeName(src, basename(path, '.java'));
  const fqcn = `${packageName(src)}.${cls}`;
  const methods = extractMethods(src);
  const byName = new Map();
  for (const m of methods) {
    if (!byName.has(m.name)) byName.set(m.name, []);
    byName.get(m.name).push(m);
  }
  const header = `package ${packageName(src)};\n\n${imports(src)}\n`;
  for (const t of methods.filter((m) => m.isTest)) {
    // The kernels and helpers this test refers to, one level deep, from the same class.
    const helpers = [];
    const seen = new Set([t.name]);
    for (const name of referencedMethodNames(t.source)) {
      if (seen.has(name) || !byName.has(name)) continue;
      seen.add(name);
      for (const h of byName.get(name)) if (!h.isTest) helpers.push(h);
    }
    const body = [...helpers.map((h) => h.source), t.source].join('\n\n');
    // APIs and features from the test and its helpers only; providers from the file's imports.
    const a = { ...analyse(body), providers: analyse(header).providers };
    if (!a.apis.length) continue;
    const readable = t.name.replace(/^test/, '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().trim();
    add({
      id: `test/${dir ? dir + '/' : ''}${cls}#${t.name}`,
      kind: 'test',
      title: `${cls}.${t.name} (unit test${dir ? `, ${dir}` : ''})`,
      summary: t.javadoc || `Unit test of ${readable || t.name} in ${cls}.`,
      text: `// ${cls}.java (excerpt: the test and the methods it uses)\n${header}\n${body}\n`,
      language: 'java',
      url: `${GH}/${path}`,
      path,
      ...a,
      run: [`tornado-test -V ${fqcn}#${t.name}`],
    });
  }
}

// ---------------------------------------------------------------------------------------------
// 4. API reference (tornado-api) and the native-library facades
const API = 'tornado-api/src/main/java/uk/ac/manchester/tornado/api/';
const API_FILES = [
  'TaskGraph', 'ImmutableTaskGraph', 'TornadoExecutionPlan', 'TornadoExecutionResult', 'TornadoProfilerResult',
  'GridScheduler', 'WorkerGrid', 'WorkerGrid1D', 'WorkerGrid2D', 'WorkerGrid3D', 'KernelContext', 'TornadoDeviceMap',
  'TornadoBackend', 'annotations/Parallel', 'annotations/Reduce', 'enums/DataTransferMode', 'enums/MMAShape',
  'enums/ProfilerMode', 'math/TornadoMath', 'common/TornadoDevice', 'tile/TileContext', 'tile/Tile', 'tile/TensorView',
  'tile/PartitionView', 'tile/DType', 'types/HalfFloat', 'types/BFloat16', 'types/FP8', 'types/matrix/Matrix2DFloat',
  'types/vectors/Float4', 'types/collections/VectorFloat', 'types/images/ImageFloat', 'utils/QuantizationUtils',
  ...tvm.list(`${API}types/arrays/`, '.java').map((p) => p.slice(API.length, -5)),
];
const PER_METHOD = new Set([
  'TaskGraph', 'ImmutableTaskGraph', 'TornadoExecutionPlan', 'TornadoExecutionResult', 'TornadoProfilerResult',
  'GridScheduler', 'WorkerGrid', 'KernelContext', 'TileContext', 'Tile', 'TensorView', 'PartitionView', 'TornadoDeviceMap',
]);
// Javadoc often lives on the interface; use it when the class method has none.
const interfaceDocs = new Map();
for (const f of ['TaskGraphInterface', 'TornadoTaskGraphInterface', 'TornadoExecutor', 'TornadoRuntime']) {
  if (!tvm.has(`${API}${f}.java`)) continue;
  for (const m of extractMethods(tvm.read(`${API}${f}.java`))) if (m.javadoc && !interfaceDocs.has(m.name)) interfaceDocs.set(m.name, m.javadoc);
}

function publicFields(src) {
  const out = [];
  const re = /(\/\*\*[\s\S]*?\*\/\s*)?(?:@\w+\s+)*public\s+((?:static\s+|final\s+)*[\w<>\[\],.?]+)\s+(\w+)\s*(?:=[^;]*)?;/g;
  for (const m of src.matchAll(re)) out.push({ decl: `${m[2]} ${m[3]}`.replace(/\s+/g, ' '), doc: m[1] ? javadocText(m[1].trim()) : '' });
  return out;
}

function apiDocs(path, cls, src, { perMethod, area, providers = [] }) {
  const pkg = packageName(src);
  const methods = extractMethods(src).filter((m) => m.isPublic && !/\bprivate\b/.test(m.header));
  for (const m of methods) if (!m.javadoc && interfaceDocs.has(m.name)) m.javadoc = interfaceDocs.get(m.name);
  const fields = publicFields(src);
  const cjd = classJavadoc(src);
  const kindOfType = (src.match(/\b(class|interface|enum|record)\s+\w+/) || [, 'class'])[1];
  const lines = [`# ${pkg}.${cls} (${kindOfType})`, '', cjd || '', ''];
  if (fields.length) {
    lines.push('## Public fields', '');
    for (const f of fields) lines.push(`- \`${f.decl}\`${f.doc ? ` - ${firstSentence(f.doc, 200)}` : ''}`);
    lines.push('');
  }
  if (kindOfType === 'enum') {
    const body = src.slice(src.indexOf('{') + 1);
    const consts = body.slice(0, body.search(/;|\}/)).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '').split(',').map((s) => s.trim().replace(/\(.*$/s, '')).filter((s) => /^[A-Z_][A-Z0-9_]*$/.test(s));
    if (consts.length) lines.push('## Constants', '', consts.map((c) => `- \`${c}\``).join('\n'), '');
  }
  if (methods.length) {
    lines.push('## Methods', '');
    for (const m of methods) lines.push(`- \`${m.header.replace(/\s*\{$/, '')}\`${m.javadoc ? ` - ${firstSentence(m.javadoc, 200)}` : ''}`);
  }
  const overview = lines.join('\n').replace(/\n{3,}/g, '\n\n');
  // Very long facades (MLX has hundreds of functions) are split so each document stays readable.
  const parts = [];
  if (overview.length > 24000) {
    const head = lines.slice(0, lines.indexOf('## Methods') + 2).join('\n');
    const items = lines.slice(lines.indexOf('## Methods') + 2);
    for (let k = 0; k < items.length; k += 120) parts.push(`${head}\n(part ${parts.length + 1})\n\n${items.slice(k, k + 120).join('\n')}`);
  } else parts.push(overview);
  parts.forEach((text, k) =>
    add({
      id: `api/${cls}${parts.length > 1 ? `/part${k + 1}` : ''}`,
      kind: 'api',
      title: `${cls} API reference${parts.length > 1 ? ` (part ${k + 1} of ${parts.length})` : ''} (${area})`,
      summary: cjd || `Public API of ${pkg}.${cls}.`,
      text,
      language: 'markdown',
      url: `${GH}/${path}`,
      path,
      apis: area === 'core' ? ['core'] : [area],
      providers,
      features: [],
    }),
  );
  if (!perMethod) return;
  const groups = new Map();
  for (const m of methods) {
    if (!groups.has(m.name)) groups.set(m.name, []);
    groups.get(m.name).push(m);
  }
  for (const [name, ms] of groups) {
    if (name === cls) continue; // constructors are on the overview
    const jd = ms.find((m) => m.javadoc)?.javadoc ?? '';
    const text = [`# ${cls}.${name}`, '', ...ms.map((m) => '```java\n' + m.header.replace(/\s*\{$/, '') + '\n```'), '', jd].join('\n');
    add({
      id: `api/${cls}#${name}`,
      kind: 'api',
      title: `${cls}.${name}()`,
      summary: jd || `${cls}.${name}: ${ms[0].header.replace(/\s*\{$/, '')}`,
      text,
      language: 'markdown',
      url: `${GH}/${path}`,
      path,
      apis: area === 'core' ? ['core'] : [area],
      features: /^with|^without|persistOnDevice|consumeFrom|transferTo|libraryTask|prebuiltTask/.test(name) ? [name] : [],
      providers,
      apiMethod: { cls, name, documented: Boolean(jd) },
    });
  }
}

const AREA = (f) =>
  f.startsWith('tile/') ? 'tile-context' : f === 'KernelContext' || f.startsWith('WorkerGrid') || f === 'GridScheduler' ? 'kernel-context' : f.startsWith('annotations/') ? 'loop-parallel' : 'core';
for (const f of API_FILES) {
  const path = `${API}${f}.java`;
  if (!tvm.has(path)) continue;
  const src = stripLicense(tvm.read(path));
  const cls = basename(f);
  apiDocs(path, cls, src, { perMethod: PER_METHOD.has(cls), area: AREA(f) });
}
// Library facades: public classes in each native-library module's root package.
for (const path of tvm.list('tornado-native-libs/', '.java')) {
  const m = path.match(/^tornado-native-libs\/tornado-(\w+)\/src\/main\/java\/uk\/ac\/manchester\/tornado\/(\w+)\/([A-Z]\w+)\.java$/);
  if (!m || !PROVIDER_NAMES[m[2]]) continue;
  const src = stripLicense(tvm.read(path));
  if (!/public\s+(final\s+)?(class|enum)\s/.test(src)) continue;
  const nPublicStatic = (src.match(/public\s+static\s+[^=;]*\(/g) || []).length;
  const isEnum = /public\s+enum\s/.test(src);
  if (nPublicStatic < 2 && !isEnum) continue;
  apiDocs(path, m[3], src, { perMethod: false, area: 'hybrid', providers: [m[2]] });
}

// ---------------------------------------------------------------------------------------------
// 5. Documentation (docs/source/*.rst, Markdown guides) and the changelog
function addSections(path, sections, { page, kind = 'doc', docsUrl, apis = [] }) {
  for (const s of sections) {
    const title = [page, ...s.path.filter((p) => p !== page)].filter(Boolean).join(' > ') || page;
    const text = s.text;
    if (text.length < 60) continue;
    const a = analyse(text);
    add({
      id: `${kind}/${slug(page)}${s.title && s.title !== page ? '#' + slug(s.title) : ''}`,
      kind,
      title,
      summary: text.replace(/```[\s\S]*?```|::|\.\. [\w-]+::.*|[*`#=_\-]{2,}/g, ' ').replace(/\s+/g, ' ').trim(),
      text: `# ${title}\n\n${text}`,
      language: path.endsWith('.rst') ? 'rst' : 'markdown',
      url: `${GH}/${path}#L${s.line ?? 1}`,
      docsUrl: docsUrl ? `${docsUrl}${s.title && s.title !== page ? '#' + slug(s.title) : ''}` : undefined,
      path,
      apis: [...new Set([...apis, ...a.apis.filter((x) => x !== 'core')])],
      features: a.features,
      providers: a.providers,
    });
  }
}

const RST_API_HINT = { 'tile-api': ['tile-context'], 'hybrid-api': ['hybrid'], programming: ['core'], 'multi-device': ['core'], 'offheap-types': ['core'] };
for (const path of tvm.list('docs/source/', '.rst')) {
  const name = basename(path, '.rst');
  const src = tvm.read(path);
  if (name === 'CHANGELOG') {
    // One document per release.
    for (const s of splitRst(src, 0).filter((x) => x.level === 1)) {
      add({
        id: `changelog/${slug(s.title)}`,
        kind: 'changelog',
        title: `Changelog: ${s.title}`,
        summary: `Release notes for TornadoVM ${s.title}.`,
        text: `# TornadoVM ${s.title}\n\n${s.text}`,
        language: 'rst',
        url: `${GH}/${path}#L${s.line}`,
        path,
      });
    }
    continue;
  }
  const sections = splitRst(cleanRst(src));
  const page = sections[0]?.path[0] || name;
  addSections(path, sections, { page, docsUrl: `${DOCS}/${name}.html`, apis: RST_API_HINT[name] ?? [] });
}
const MD_DOCS = [
  'README.md',
  'docs/CONSUME-FROM-UNIFIED-MEMORY.md',
  'LEYDEN_GRAALVM_NATIVE_IMAGE.md',
  'INSTALL_FROM_SOURCE.md',
  ...tvm.list('tornado-native-libs/', '.md').filter((p) => !/ROADMAP|CHANGELOG/i.test(p)),
];
for (const path of MD_DOCS) {
  if (!tvm.has(path)) continue;
  const sections = splitMarkdown(tvm.read(path));
  const mod = path.startsWith('tornado-native-libs/') && path.split('/').length > 2 ? path.split('/')[1] : '';
  const page = sections[0]?.path[0] || basename(path, '.md');
  const providerKey = mod.replace(/^tornado-/, '');
  addSections(path, sections, {
    page: mod && !page.toLowerCase().includes(providerKey) ? `${mod}: ${page}` : page,
    apis: path.startsWith('tornado-native-libs/') ? ['hybrid'] : [],
  });
}

// ---------------------------------------------------------------------------------------------
// 6. Install matrix (config/install.json) as a document, so search finds it too
{
  const rows = install.targets.map(
    (t) =>
      `| ${t.os} ${t.arch} | ${t.backend} | ${t.sdkman ? `\`sdk install tornadovm ${VERSION}-jdk21-${t.backend}\`` : 'download only'} | ${t.devices} |`,
  );
  add({
    id: 'install/sdks',
    kind: 'doc',
    title: `Install TornadoVM ${VERSION}: SDKs by OS and backend`,
    summary: `Which TornadoVM ${VERSION} SDK to install for each operating system and GPU, with SDKMAN commands and Maven coordinates.`,
    text: [
      `# Install TornadoVM ${VERSION}`,
      '',
      '| Platform | Backend | SDKMAN (JDK 21) | Devices |',
      '|---|---|---|---|',
      ...rows,
      '',
      `Use \`${VERSION}-jdk22plus-<backend>\` instead of \`-jdk21-\` for JDK 22 and newer.`,
      `Manual download: https://github.com/beehive-lab/TornadoVM/releases/download/v${VERSION}/tornadovm-${VERSION}-jdk21-<zip>, then set TORNADOVM_HOME to the extracted folder and add $TORNADOVM_HOME/bin to PATH. Check with \`tornado --devices\`.`,
      '',
      ...install.notes.map((n) => `- ${n}`),
    ].join('\n'),
    language: 'markdown',
    url: 'https://www.tornadovm.org/downloads',
    path: 'config/install.json',
    apis: [],
  });
}

// ---------------------------------------------------------------------------------------------
// 7. Benchmark suite: Java vs TornadoVM porting pairs and the benchmarking method
let bench = null;
if (!args['no-benchmarks']) {
  bench = new GitTree(resolve(args.benchmarks), args['benchmarks-ref']);
  const ROOT = 'src/main/java/uk/ac/manchester/tornado/benchmarks/';
  const readme = bench.read('README.md');
  const described = new Map();
  for (const m of readme.matchAll(/^\|\s*`(\w+)`\s*\|\s*([^|]+?)\s*\|\s*(1D|2D|3D)\s*\|/gm)) described.set(m[1], { what: m[2], dims: m[3] });
  const kernelLibs = new Map();
  for (const p of bench.list(ROOT, '.java')) {
    if (p.slice(ROOT.length).includes('/')) continue;
    kernelLibs.set(basename(p, '.java'), stripLicense(bench.read(p)));
  }
  const dirs = [...new Set(bench.list(ROOT, '.java').map((p) => p.slice(ROOT.length)).filter((r) => r.includes('/')).map((r) => r.split('/')[0]))];
  for (const dir of dirs.sort()) {
    const files = bench.list(`${ROOT}${dir}/`, '.java');
    const javaF = files.find((f) => /Java\.java$/.test(f));
    const tornadoF = files.find((f) => /Tornado\.java$/.test(f));
    if (!javaF || !tornadoF) continue;
    const javaSrc = stripLicense(bench.read(javaF));
    const tornadoSrc = stripLicense(bench.read(tornadoF));
    // The kernel methods the TornadoVM version puts in its TaskGraph (Owner::method).
    const kernels = [];
    for (const m of tornadoSrc.matchAll(/\.task\(\s*"[^"]*"\s*,\s*(\w+)::(\w+)/g)) {
      const lib = kernelLibs.get(m[1]) ?? (m[1] === basename(tornadoF, '.java') ? tornadoSrc : null);
      if (!lib) continue;
      for (const meth of extractMethods(lib).filter((x) => x.name === m[2])) kernels.push({ owner: m[1], meth });
    }
    const uniq = [...new Map(kernels.map((k) => [`${k.owner}.${k.meth.start}`, k])).values()];
    const info = described.get(dir);
    const runCmd = info
      ? `python3 bin/tornado-benchmarks.py --benchmark ${dir} --validate --jvm="-Xms4G -Xmx4G"`
      : `tornado --module-path target/tornadovm-benchmark-suite.jar:target/lib -m tornado.benchmark.suite/uk.ac.manchester.tornado.benchmarks.BenchmarkRunner --params="${dir}"`;
    const a = analyse(tornadoSrc + uniq.map((k) => k.meth.source).join('\n'));
    const text = [
      `# Porting pair: ${dir}${info ? ` (${info.what}, ${info.dims})` : ''}`,
      '',
      'The same computation written as plain sequential Java and as TornadoVM. Both versions call the same kernel',
      'method: the TornadoVM version only adds a TaskGraph (what runs and which data moves) and a',
      'TornadoExecutionPlan (how it runs), and the @Parallel annotation marks the loops to parallelize.',
      '',
      '## 1. Kernel method (shared by both versions)',
      '',
      ...uniq.map((k) => `From ${k.owner}.java:\n\n\`\`\`java\n${k.meth.source.trim()}\n\`\`\``),
      '',
      `## 2. Sequential Java version (${basename(javaF)})`,
      '',
      '```java',
      javaSrc.trim(),
      '```',
      '',
      `## 3. TornadoVM version (${basename(tornadoF)})`,
      '',
      '```java',
      tornadoSrc.trim(),
      '```',
      '',
      '## Run and validate',
      '',
      '```bash',
      runCmd,
      '```',
      '',
      'With --validate the suite compares the TornadoVM result with the sequential Java result.',
    ].join('\n');
    add({
      id: `porting-pair/${dir}`,
      kind: 'porting-pair',
      title: `${dir}: sequential Java vs TornadoVM (porting pair)`,
      summary: `${info ? info.what : dir} written as sequential Java and as TornadoVM (${[...new Set(uniq.map((k) => `${k.owner}.${k.meth.name}`))].join(', ') || 'kernel'}), with validation.`,
      text,
      language: 'markdown',
      url: null,
      path: `${ROOT}${dir}/`,
      source: 'tornadovm-benchmark-suite',
      ...a,
      run: [runCmd],
      kernel: dir,
    });
  }
  // How to measure: the benchmark driver, a JMH benchmark and the README's measuring sections.
  for (const p of [`${ROOT}BenchmarkDriver.java`, `${ROOT}sgemm/JMHSgemm.java`]) {
    if (!bench.has(p)) continue;
    const src = stripLicense(bench.read(p));
    const cls = typeName(src, basename(p, '.java'));
    add({
      id: `benchmarking/${cls}`,
      kind: 'benchmarking',
      title: `${cls}: how the benchmark suite measures TornadoVM`,
      summary:
        cls === 'BenchmarkDriver'
          ? 'Benchmark driver: warm-up, timed iterations, median/average/best times and validation against the Java version.'
          : 'JMH benchmark of a TornadoVM kernel: setup of the TaskGraph and execution plan outside the measured method.',
      text: src,
      language: 'java',
      url: null,
      path: p,
      source: 'tornadovm-benchmark-suite',
      ...analyse(src),
    });
  }
  for (const s of splitMarkdown(readme).filter((x) => /Run|What to expect|Smoke test|one benchmark/i.test(x.title))) {
    add({
      id: `benchmarking/readme#${slug(s.title)}`,
      kind: 'benchmarking',
      title: `Benchmark suite: ${s.title}`,
      summary: s.text.replace(/```[\s\S]*?```|\|/g, ' ').replace(/\s+/g, ' ').trim(),
      text: `# ${s.title}\n\n${s.text}`,
      language: 'markdown',
      url: null,
      path: 'README.md',
      source: 'tornadovm-benchmark-suite',
    });
  }
}

// ---------------------------------------------------------------------------------------------
// API methods: link to code that uses them, and quote the docs when the method has no Javadoc
const RANK = { example: 0, 'porting-pair': 1, 'library-example': 2, test: 3 };
const codeDocs = docs.filter((d) => d.kind in RANK).sort((x, y) => RANK[x.kind] - RANK[y.kind]);
const proseDocs = docs.filter((d) => d.kind === 'doc');
for (const d of docs) {
  if (!d.apiMethod) continue;
  const { cls, name, documented } = d.apiMethod;
  const call = new RegExp(`\\.${name}\\s*\\(`);
  const users = codeDocs.filter((c) => call.test(c.text) && (c.text.includes(cls) || cls === 'TornadoExecutionPlan' || cls === 'TaskGraph')).slice(0, 6);
  if (!documented) {
    const mention = proseDocs.find((p) => p.text.includes(`${name}(`) || p.text.includes(`\`\`${name}`));
    if (mention) {
      const at = Math.max(0, mention.text.indexOf(name) - 300);
      d.text += `\n\n## From the documentation (${mention.title})\n\n...${mention.text.slice(at, at + 900).trim()}...`;
      if (!d.summary || d.summary.startsWith(`${cls}.${name}:`)) d.summary = firstSentence(mention.text.slice(mention.text.indexOf(name) - 120 > 0 ? mention.text.indexOf(name) - 120 : 0).replace(/^[^.]*?\.\s/, ''), 300);
    }
  }
  if (users.length) d.text += `\n\n## Code that uses it\n\n${users.map((u) => `- ${u.id}: ${u.title}`).join('\n')}\n\nRead one with get_example or fetch.`;
  delete d.apiMethod;
}

// ---------------------------------------------------------------------------------------------
// Search index: BM25 postings over weighted fields
const N = docs.length;
const postings = new Map();
const lengths = new Array(N);
docs.forEach((d, i) => {
  const idParts = d.id.replace(/[/#~]/g, ' ');
  const tokens = [
    ...rep(tokenize(d.title), 3),
    ...rep(tokenize(d.summary), 2),
    ...rep(tokenize(`${idParts} ${d.apis.join(' ')} ${d.features.join(' ')} ${d.providers.map((p) => `${p} ${PROVIDER_NAMES[p] ?? ''}`).join(' ')}`), 2),
    ...tokenize(d.text).slice(0, 4000),
  ];
  lengths[i] = tokens.length;
  const tf = new Map();
  for (const t of tokens) tf.set(t, (tf.get(t) ?? 0) + 1);
  for (const [t, f] of tf) {
    if (!postings.has(t)) postings.set(t, []);
    postings.get(t).push(i, f);
  }
});
function rep(arr, k) {
  const out = [];
  for (let j = 0; j < k; j++) out.push(...arr);
  return out;
}
// Terms in nearly every document carry no signal; dropping them keeps the bundle small.
for (const [t, p] of postings) if (p.length / 2 > N * 0.6) postings.delete(t);

// ---------------------------------------------------------------------------------------------
// Write
const out = resolve(args.out);
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'assets/d'), { recursive: true });
const meta = docs.map((d, i) => ({
  id: d.id,
  kind: d.kind,
  title: d.title,
  summary: d.summary,
  url: d.url,
  docsUrl: d.docsUrl,
  apis: d.apis,
  features: d.features,
  providers: d.providers,
  run: d.run,
  source: d.source ?? 'TornadoVM',
  chars: d.text.length,
  n: i,
}));
docs.forEach((d, i) => writeFileSync(join(out, `assets/d/${i}.json`), JSON.stringify({ ...meta[i], language: d.language, path: d.path, text: d.text })));
const avgdl = lengths.reduce((s, x) => s + x, 0) / N;
writeFileSync(join(out, 'meta.json'), JSON.stringify(meta));
writeFileSync(join(out, 'postings.json'), JSON.stringify({ N, avgdl, lengths, terms: Object.fromEntries(postings) }));

const count = (key) => docs.reduce((acc, d) => ((acc[d[key]] = (acc[d[key]] ?? 0) + 1), acc), {});
const byApi = {};
for (const d of docs) for (const a of d.apis) byApi[a] = (byApi[a] ?? 0) + 1;
const manifest = {
  tornadovmVersion: VERSION,
  tornadovm: { ref: tvm.ref, commit: tvm.commit },
  benchmarkSuite: bench ? { ref: bench.ref, commit: bench.commit } : null,
  builtAt: new Date().toISOString(),
  documents: N,
  byKind: count('kind'),
  byApi,
  providers: [...new Set(docs.flatMap((d) => d.providers))].sort(),
  install,
};
writeFileSync(join(out, 'assets/manifest.json'), JSON.stringify(manifest, null, 2));
writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest));
// The worker imports this module: JSON.parse on a string literal starts faster than an object literal.
const asModule = (name, value) => `export const ${name} = JSON.parse(${JSON.stringify(JSON.stringify(value))});\n`;
writeFileSync(
  join(out, 'bundle.mjs'),
  asModule('meta', meta) + asModule('postings', { N, avgdl, lengths, terms: Object.fromEntries(postings) }) + asModule('manifest', manifest),
);

const sizeOf = (f) => (readFileSync(join(out, f)).length / 1024 / 1024).toFixed(2) + ' MB';
console.log(`Indexed ${N} documents from TornadoVM ${tvm.ref} (${tvm.commit.slice(0, 10)})${bench ? ` and the benchmark suite ${bench.ref} (${bench.commit.slice(0, 10)})` : ''}`);
console.log('By kind:', manifest.byKind);
console.log('By API:', byApi);
console.log(`meta.json ${sizeOf('meta.json')}, postings.json ${sizeOf('postings.json')}, ${postings.size} terms`);
