// A small Java source reader: enough to find methods, their Javadoc, and which TornadoVM APIs a
// file uses. It is not a parser; it tracks braces outside comments and string literals.

/** Removes the leading license block comment. */
export function stripLicense(src) {
  return src.replace(/^\s*\/\*[\s\S]*?\*\/\s*/, (m) => (/licen[cs]e|copyright/i.test(m) ? '' : m));
}

/** Turns a Javadoc comment into plain text. */
export function javadocText(comment) {
  return comment
    .replace(/^\/\*\*|\*\/$/g, '')
    .split('\n')
    .map((l) => l.replace(/^\s*\*\s?/, ''))
    .join('\n')
    .replace(/\{@(?:code|literal)\s+([^}]*)\}/g, '`$1`')
    .replace(/\{@(?:link|linkplain)\s+([^}\s]*)(?:\s+([^}]*))?\}/g, (_, ref, label) => '`' + (label || ref.replace('#', '.')) + '`')
    .replace(/<\/?(p|ul|ol|li|b|i|em|strong|br|code|pre|h\d)[^>]*>/gi, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function firstSentence(text, max = 300) {
  const flat = text.replace(/\s+/g, ' ').trim();
  const m = flat.match(/^(.+?[.!?])(\s|$)/);
  const s = m ? m[1] : flat;
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

/**
 * Masks comments and string/char literals with spaces (same length), so brace and keyword scans
 * see only code while offsets still index the original text.
 */
function mask(src) {
  const out = src.split('');
  let i = 0;
  const n = src.length;
  const blank = (a, b) => {
    for (let k = a; k < b; k++) if (out[k] !== '\n') out[k] = ' ';
  };
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === '/' && d === '/') {
      const e = src.indexOf('\n', i);
      const end = e < 0 ? n : e;
      blank(i, end);
      i = end;
    } else if (c === '/' && d === '*') {
      const e = src.indexOf('*/', i + 2);
      const end = e < 0 ? n : e + 2;
      blank(i, end);
      i = end;
    } else if (c === '"' && src.startsWith('"""', i)) {
      const e = src.indexOf('"""', i + 3);
      const end = e < 0 ? n : e + 3;
      blank(i + 1, end - 1);
      i = end;
    } else if (c === '"' || c === "'") {
      let k = i + 1;
      while (k < n && src[k] !== c && src[k] !== '\n') k += src[k] === '\\' ? 2 : 1;
      blank(i + 1, k);
      i = k + 1;
    } else {
      i++;
    }
  }
  return out.join('');
}

const CONTROL = /^(if|for|while|switch|catch|synchronized|try|do|else|return|new|throw)\b/;

/**
 * Finds method declarations (with bodies, or abstract/interface ones ending in ';').
 * Returns { name, start, end, header, javadoc, annotations, source, isTest, isStatic }.
 * `start` includes the Javadoc and annotations in front of the method.
 */
export function extractMethods(src) {
  const m = mask(src);
  const methods = [];
  let depth = 0;
  let segStart = 0; // start of the current member segment (after the last ; { or })
  let inMethodUntil = -1; // depth at which the current method body closes
  for (let i = 0; i < m.length; i++) {
    const c = m[i];
    if (c !== '{' && c !== '}' && c !== ';') continue;
    if (inMethodUntil >= 0) {
      if (c === '{') depth++;
      else if (c === '}') {
        depth--;
        if (depth === inMethodUntil) {
          const meth = methods[methods.length - 1];
          meth.end = i + 1;
          meth.source = src.slice(meth.start, meth.end);
          inMethodUntil = -1;
          segStart = i + 1;
        }
      }
      continue;
    }
    const segment = m.slice(segStart, i);
    const header = segment.replace(/@\w+(\.\w+)*(\s*\([^)]*\))?/g, ' ').replace(/\s+/g, ' ').trim();
    const sig = header.match(/([A-Za-z_$][\w$]*)\s*\(([^()]*(\([^()]*\))?[^()]*)\)\s*(throws\s+[\w.,\s]+)?$/);
    const looksLikeMethod =
      sig &&
      !CONTROL.test(header) &&
      !header.includes('=') &&
      !/\b(class|interface|enum|record)\b/.test(header) &&
      !header.includes('->') &&
      // A declaration has a type or modifier before the name; a call statement ("foo(x);") does not.
      /(?:^|\s)[\w$<>\[\],.?]+\s+[A-Za-z_$][\w$]*\s*\(/.test(header);
    if (c === '{') {
      if (looksLikeMethod) {
        const startOff = segStart + segment.search(/\S/);
        const rawSegment = src.slice(startOff, i);
        const jd = rawSegment.match(/\/\*\*[\s\S]*?\*\//);
        methods.push({
          name: sig[1],
          start: startOff,
          end: -1,
          header: src.slice(startOff, i).replace(/\/\*\*[\s\S]*?\*\//, '').replace(/\/\/[^\n]*/g, '').replace(/\s+/g, ' ').trim(),
          javadoc: jd ? javadocText(jd[0]) : '',
          isTest: /@Test\b/.test(rawSegment),
          isStatic: /\bstatic\b/.test(header),
          isPublic: /\bpublic\b/.test(header),
        });
        inMethodUntil = depth;
      }
      depth++;
      segStart = i + 1;
    } else if (c === '}') {
      depth--;
      segStart = i + 1;
    } else {
      // ';' : an abstract or interface method has a signature and no body.
      if (looksLikeMethod && /\)\s*(throws\s+[\w.,\s]+)?$/.test(header)) {
        const startOff = segStart + segment.search(/\S/);
        const rawSegment = src.slice(startOff, i + 1);
        const jd = rawSegment.match(/\/\*\*[\s\S]*?\*\//);
        methods.push({
          name: sig[1],
          start: startOff,
          end: i + 1,
          header: rawSegment.replace(/\/\*\*[\s\S]*?\*\//, '').replace(/\/\/[^\n]*/g, '').replace(/\s+/g, ' ').replace(/;$/, '').trim(),
          javadoc: jd ? javadocText(jd[0]) : '',
          source: rawSegment,
          isTest: false,
          isStatic: /\bstatic\b/.test(header),
          isPublic: /\bpublic\b/.test(header) || true,
          abstract: true,
        });
      }
      segStart = i + 1;
    }
  }
  return methods.filter((x) => x.end > 0);
}

/** The Javadoc right before the top-level type declaration. */
export function classJavadoc(src) {
  const m = src.match(/(\/\*\*[\s\S]*?\*\/)\s*(?:@[\w.]+(?:\([^)]*\))?\s*)*(?:public\s+)?(?:final\s+|abstract\s+)*(?:class|interface|enum|record)\s+\w+/);
  return m ? javadocText(m[1]) : '';
}

export function typeName(src, fallback) {
  const m = mask(src).match(/\b(?:class|interface|enum|record)\s+([A-Za-z_]\w*)/);
  return m ? m[1] : fallback;
}

/** `tornado ...` commands written in the file's comments ("How to run"). */
export function runCommands(src) {
  const cmds = new Set();
  for (const line of src.split('\n')) {
    const l = line.replace(/^\s*(\*|\/\/)\s?/, '').trim();
    if (/^\$?\s*tornado\s+.*(-m\s|--module|-cp|--jvm|--threadInfo|--printKernel|--params|-jar)/.test(l) || /^\$?\s*tornado-test\s/.test(l)) {
      cmds.add(l.replace(/^\$\s*/, '').replace(/<\/?code>/g, '').trim());
    }
  }
  return [...cmds];
}

const PROVIDERS = {
  cublas: 'cuBLAS / hipBLAS',
  cudnn: 'cuDNN / MIOpen',
  cufft: 'cuFFT / hipFFT',
  cusparse: 'cuSPARSE / hipSPARSE',
  curand: 'cuRAND / hipRAND',
  cutlass: 'CUTLASS',
  cuvs: 'cuVS',
  nccl: 'NCCL',
  mlx: 'Apple MLX',
  clblast: 'CLBlast',
  cudf: 'cuDF',
  portable: 'portable (any backend)',
};
export const PROVIDER_NAMES = PROVIDERS;

const PLAN_FEATURES = /\.(with[A-Z]\w*|persistOnDevice|consumeFromDevice|consumeFromUnifiedMemory|transferToDevice|transferToHost|prebuiltTask|libraryTask|freeDeviceMemory|resetDevice|printTraceExecutionPlan|getTraceExecutionPlan|snapshot|execute|getProfilerResult|addWorkerGrid|setLocalWork|setGlobalWork)\s*\(/g;

/** Which TornadoVM APIs, execution-plan features and library providers a source uses. */
export function analyse(src) {
  const code = mask(src);
  const apis = new Set();
  if (/@Parallel\b|@Reduce\b/.test(code)) apis.add('loop-parallel');
  if (/\bKernelContext\b/.test(code)) apis.add('kernel-context');
  if (/\bTileContext\b|\.tile\.|\bTile[A-Z]\w*\b/.test(code) && /tornado\.api\.tile|TileContext/.test(src)) apis.add('tile-context');
  if (/\.libraryTask\s*\(|\bLibraryTask\b/.test(code)) apis.add('hybrid');
  if (/\bTaskGraph\b|\bTornadoExecutionPlan\b/.test(code)) apis.add('core');

  const features = new Set();
  for (const m of code.matchAll(PLAN_FEATURES)) features.add(m[1]);
  for (const m of src.matchAll(/DataTransferMode\.(\w+)/g)) features.add(`DataTransferMode.${m[1]}`);
  if (/\bGridScheduler\b/.test(code)) features.add('GridScheduler');
  if (/\bWorkerGrid[123]D\b/.test(code)) features.add('WorkerGrid');
  if (/\bLocalMemory\b|allocateFloatLocalArray|allocate\w*LocalArray/.test(code)) features.add('local-memory');
  if (/\.localBarrier\s*\(|\.globalBarrier\s*\(/.test(code)) features.add('barrier');
  if (/\bHalfFloat\b|HalfFloatArray/.test(code)) features.add('fp16');
  if (/\bInt8Array\b|quantiz/i.test(code)) features.add('quantization');
  if (/\bTornadoDeviceMap\b|getDevice\s*\(|TornadoRuntimeProvider\.getTornadoRuntime\(\)\.getBackend/.test(code)) features.add('device-selection');
  if (/\bTornadoMath\b/.test(code)) features.add('TornadoMath');
  if (/\bVectorFloat\w*|\bFloat[234]\b|\bFloat[48]\b|\bInt[234]\b/.test(code)) features.add('vector-types');
  if (/\b(Matrix2DFloat|Matrix3DFloat|Matrix2DInt|ImageFloat\d?|VolumeShort)\b/.test(code)) features.add('matrix-types');

  const providers = new Set();
  for (const m of src.matchAll(/import\s+(?:static\s+)?uk\.ac\.manchester\.tornado\.(\w+)\./g)) {
    if (PROVIDERS[m[1]]) providers.add(m[1]);
  }
  if (apis.has('hybrid') && /\bCuBlas\w*\b/.test(code)) providers.add('cublas');
  if (apis.has('hybrid') && /\bMlx\w*\b/.test(code)) providers.add('mlx');
  return { apis: [...apis], features: [...features].sort(), providers: [...providers].sort() };
}

/** Methods referenced as `Owner::name` or called as `name(` inside the given text. */
export function referencedMethodNames(text) {
  const names = new Set();
  for (const m of text.matchAll(/::\s*([a-zA-Z_]\w*)/g)) names.add(m[1]);
  for (const m of text.matchAll(/\b([a-z_]\w*)\s*\(/g)) names.add(m[1]);
  return names;
}

export function packageName(src) {
  const m = src.match(/^\s*package\s+([\w.]+)\s*;/m);
  return m ? m[1] : '';
}

export function imports(src) {
  return (src.match(/^import\s+[^;]+;/gm) || []).join('\n');
}
