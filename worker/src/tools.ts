import { byId, manifest, meta, type Doc, type DocMeta, type Kind } from './data';
import { search, type Filters } from './search';

export interface Ctx {
  loadDoc(n: number): Promise<Doc>;
  baseUrl: string;
}

export interface ToolResult {
  content: { type: 'text'; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export class ToolError extends Error {}

const APIS = ['loop-parallel', 'kernel-context', 'tile-context', 'hybrid', 'core'];
const KINDS: Kind[] = ['example', 'library-example', 'porting-pair', 'api', 'doc', 'test', 'benchmarking', 'changelog'];

export const docUrl = (d: DocMeta, base: string) => d.url ?? `${base}/doc/${encodeURIComponent(d.id)}`;

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

// ---------------------------------------------------------------------------------------------
// Execution-API topics: which reference pages, docs and examples explain each part of the
// TaskGraph / ImmutableTaskGraph / TornadoExecutionPlan API.
const TOPICS: Record<string, { about: string; api: string[]; docs: string; feature?: string }> = {
  'task-graph': {
    about: 'Building a TaskGraph: tasks, data transfers, and taking an ImmutableTaskGraph snapshot.',
    api: ['api/TaskGraph', 'api/TaskGraph#task', 'api/TaskGraph#transferToDevice', 'api/TaskGraph#transferToHost', 'api/TaskGraph#snapshot', 'api/ImmutableTaskGraph'],
    docs: 'TaskGraph tasks transferToDevice transferToHost snapshot ImmutableTaskGraph programming',
    feature: 'snapshot',
  },
  'transfer-modes': {
    about: 'DataTransferMode (FIRST_EXECUTION, EVERY_EXECUTION, UNDER_DEMAND) and when data moves between host and device.',
    api: ['api/DataTransferMode', 'api/TaskGraph#transferToDevice', 'api/TaskGraph#transferToHost', 'api/TornadoExecutionResult'],
    docs: 'DataTransferMode FIRST_EXECUTION EVERY_EXECUTION UNDER_DEMAND data transfers host device',
    feature: 'DataTransferMode.UNDER_DEMAND',
  },
  'execution-plan': {
    about: 'Creating a TornadoExecutionPlan from ImmutableTaskGraphs, executing it, and reading the TornadoExecutionResult.',
    api: ['api/TornadoExecutionPlan', 'api/TornadoExecutionPlan#execute', 'api/ImmutableTaskGraph', 'api/TornadoExecutionResult'],
    docs: 'TornadoExecutionPlan execute ImmutableTaskGraph execution plan result',
    feature: 'execute',
  },
  'grid-scheduler': {
    about: 'Thread-grid configuration with GridScheduler and WorkerGrid1D/2D/3D; required for KernelContext and TileContext kernels.',
    api: ['api/GridScheduler', 'api/WorkerGrid', 'api/WorkerGrid1D', 'api/WorkerGrid2D', 'api/TornadoExecutionPlan#withGridScheduler'],
    docs: 'GridScheduler WorkerGrid local work group size global work KernelContext',
    feature: 'GridScheduler',
  },
  devices: {
    about: 'Selecting devices and backends, running on several devices, and concurrency inside a plan.',
    api: ['api/TornadoExecutionPlan#withDevice', 'api/TornadoDeviceMap', 'api/TornadoDevice', 'api/TornadoExecutionPlan#withConcurrentDevices', 'api/TornadoExecutionPlan#withIntraPlanConcurrency'],
    docs: 'multi device selection backend withDevice concurrent devices TornadoDeviceMap',
    feature: 'withDevice',
  },
  'cuda-graphs': {
    about: 'Capturing and replaying a plan as a CUDA Graph (CUDA backend), including library tasks.',
    api: ['api/TornadoExecutionPlan#withCUDAGraph', 'api/TornadoExecutionPlan#withCUDAPendingLaunchCount'],
    docs: 'CUDA Graph capture replay withCUDAGraph',
    feature: 'withCUDAGraph',
  },
  'persist-consume': {
    about: 'Keeping data on the device across task graphs with persistOnDevice/consumeFromDevice, and unified memory.',
    api: ['api/TaskGraph#persistOnDevice', 'api/TaskGraph#consumeFromDevice', 'api/TaskGraph#consumeFromUnifiedMemory'],
    docs: 'persistOnDevice consumeFromDevice keep data on device across task graphs unified memory',
    feature: 'persistOnDevice',
  },
  profiling: {
    about: 'Measuring kernels and transfers with the TornadoVM profiler.',
    api: ['api/TornadoExecutionPlan#withProfiler', 'api/ProfilerMode', 'api/TornadoProfilerResult'],
    docs: 'profiler withProfiler ProfilerMode kernel time copy in copy out',
    feature: 'withProfiler',
  },
  'warm-up': {
    about: 'Removing JIT-compilation time from measurements: warm-up and pre-compilation.',
    api: ['api/TornadoExecutionPlan#withWarmUpIterations', 'api/TornadoExecutionPlan#withWarmUpTime', 'api/TornadoExecutionPlan#withPreCompilation'],
    docs: 'warm up pre-compilation JIT compilation first iteration',
    feature: 'withPreCompilation',
  },
  debugging: {
    about: 'Printing generated kernels, thread info and the execution trace; compiler flags.',
    api: ['api/TornadoExecutionPlan#withPrintKernel', 'api/TornadoExecutionPlan#withThreadInfo', 'api/TornadoExecutionPlan#printTraceExecutionPlan', 'api/TornadoExecutionPlan#withCompilerFlags'],
    docs: 'printKernel threadInfo debug flags generated kernel trace',
    feature: 'withPrintKernel',
  },
  memory: {
    about: 'Device memory limits, freeing device memory, staged transfers, and off-heap array types.',
    api: ['api/TornadoExecutionPlan#withMemoryLimit', 'api/TornadoExecutionPlan#freeDeviceMemory', 'api/TornadoExecutionPlan#withStagedTransfers', 'api/FloatArray'],
    docs: 'memory limit off-heap types FloatArray device memory free',
    feature: 'withMemoryLimit',
  },
  'batch-and-shapes': {
    about: 'Processing data larger than device memory in batches, and dynamic shapes.',
    api: ['api/TornadoExecutionPlan#withBatch', 'api/TornadoExecutionPlan#withDynamicShapes'],
    docs: 'batch processing withBatch dynamic shapes',
    feature: 'withBatch',
  },
};

// ---------------------------------------------------------------------------------------------
export const TOOLS = [
  {
    name: 'search',
    title: 'Search TornadoVM knowledge',
    description:
      'Full-text search over TornadoVM documentation, API reference, runnable examples, library-task (cuBLAS, cuDNN, cuFFT, MLX, NCCL, hipBLAS...) programs, unit tests, and sequential-Java-vs-TornadoVM porting pairs. Returns ids to pass to fetch. Optional filters narrow by document kind, API style or library provider.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What to look for, e.g. "reduction with KernelContext local memory" or "TornadoExecutionPlan withCUDAGraph".' },
        kind: { type: 'string', enum: KINDS, description: 'Only this kind of document.' },
        api: { type: 'string', enum: APIS, description: 'Only documents using this programming API.' },
        provider: { type: 'string', description: 'Only documents using this native library provider, e.g. cublas, cudnn, cufft, mlx, nccl, clblast.' },
        limit: { type: 'integer', minimum: 1, maximum: 25, default: 10 },
      },
      required: ['query'],
    },
    annotations: { title: 'Search TornadoVM knowledge', ...READ_ONLY },
  },
  {
    name: 'fetch',
    title: 'Fetch a TornadoVM document',
    description: 'Returns the full text of a document found with search or find_examples (source code, documentation section or API reference), with its URL and metadata.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'Document id from search, e.g. "example/compute/BlackScholes".' } },
      required: ['id'],
    },
    annotations: { title: 'Fetch a TornadoVM document', ...READ_ONLY },
  },
  {
    name: 'find_examples',
    title: 'Find TornadoVM code examples',
    description:
      'Lists runnable TornadoVM code for a programming style. APIs: loop-parallel (@Parallel/@Reduce loops, the easiest start), kernel-context (KernelContext: explicit thread ids, local memory, barriers), tile-context (TileContext: tiled kernels, tensor cores, attention/GEMM), hybrid (libraryTask calls to cuBLAS/cuDNN/cuFFT/MLX/NCCL/hipBLAS... inside a TaskGraph), core (TaskGraph/TornadoExecutionPlan usage). Filter further by topic, provider or execution-plan feature (e.g. withCUDAGraph, persistOnDevice, GridScheduler).',
    inputSchema: {
      type: 'object',
      properties: {
        api: { type: 'string', enum: APIS },
        query: { type: 'string', description: 'Topic, e.g. "matrix multiplication", "softmax", "histogram".' },
        provider: { type: 'string', description: 'Native library provider for hybrid code, e.g. cublas, cudnn, mlx, nccl.' },
        feature: { type: 'string', description: 'Execution-plan or TaskGraph feature used, e.g. withCUDAGraph, persistOnDevice, GridScheduler, local-memory, fp16.' },
        include_tests: { type: 'boolean', default: false, description: 'Also return unit-test excerpts (many more, smaller programs).' },
        limit: { type: 'integer', minimum: 1, maximum: 30, default: 12 },
      },
    },
    annotations: { title: 'Find TornadoVM code examples', ...READ_ONLY },
  },
  {
    name: 'get_example',
    title: 'Get a TornadoVM example',
    description: 'Returns the source code of an example, library-task program, unit test or porting pair, with the command that runs it and the APIs and features it uses.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'Id from find_examples or search.' } },
      required: ['id'],
    },
    annotations: { title: 'Get a TornadoVM example', ...READ_ONLY },
  },
  {
    name: 'get_porting_pair',
    title: 'Compare sequential Java with TornadoVM',
    description:
      'Returns the same computation written as plain sequential Java and as TornadoVM (kernel method, TaskGraph, TornadoExecutionPlan, validation), from the TornadoVM benchmark suite. Use it as a template when turning a Java loop into GPU code. Call without a kernel to list the available pairs.',
    inputSchema: {
      type: 'object',
      properties: { kernel: { type: 'string', description: 'Benchmark name, e.g. saxpy, sgemm, blackscholes, nbody, stencil, dft, mandelbrot, spmv.' } },
    },
    annotations: { title: 'Compare sequential Java with TornadoVM', ...READ_ONLY },
  },
  {
    name: 'get_execution_api',
    title: 'Explain the TaskGraph and TornadoExecutionPlan API',
    description:
      'Reference, documentation and examples for one part of the TornadoVM host API: how to build a TaskGraph, choose data-transfer modes, configure and run a TornadoExecutionPlan (devices, grids, CUDA Graphs, profiling, warm-up, memory, batches).',
    inputSchema: {
      type: 'object',
      properties: { topic: { type: 'string', enum: Object.keys(TOPICS) } },
      required: ['topic'],
    },
    annotations: { title: 'Explain the TaskGraph and TornadoExecutionPlan API', ...READ_ONLY },
  },
  {
    name: 'get_install',
    title: 'Install TornadoVM',
    description: 'How to install the current TornadoVM release for an operating system and GPU backend: SDKMAN command, SDK download, Maven/JBang coordinates, and how to check the device is found.',
    inputSchema: {
      type: 'object',
      properties: {
        os: { type: 'string', enum: ['linux', 'macos', 'windows'] },
        backend: { type: 'string', enum: ['opencl', 'cuda', 'metal', 'hip'] },
        jdk: { type: 'string', enum: ['jdk21', 'jdk22plus'], description: 'jdk21 for JDK 21, jdk22plus for JDK 22 and newer. Default jdk21.' },
      },
    },
    annotations: { title: 'Install TornadoVM', ...READ_ONLY },
  },
] as const;

// ---------------------------------------------------------------------------------------------
type Args = Record<string, unknown>;

const str = (a: Args, k: string): string | undefined => (typeof a[k] === 'string' && (a[k] as string).trim() ? (a[k] as string).trim() : undefined);
const int = (a: Args, k: string, def: number, max: number) => {
  const v = Number(a[k]);
  return Number.isFinite(v) && v >= 1 ? Math.min(Math.floor(v), max) : def;
};

function text(t: string, structured?: Record<string, unknown>): ToolResult {
  return { content: [{ type: 'text', text: t }], ...(structured ? { structuredContent: structured } : {}) };
}

function resolveDoc(id: string): DocMeta {
  const d = byId.get(id) ?? byId.get(decodeURIComponent(id));
  if (d) return d;
  const near = search(id.replace(/[/#_~-]/g, ' '), {}, 5).map((h) => h.doc.id);
  throw new ToolError(`No document with id "${id}".${near.length ? ` Closest ids: ${near.join(', ')}` : ''}`);
}

function line(d: DocMeta) {
  const tags = [d.kind, ...d.apis.filter((a) => a !== 'core'), ...d.providers].join(', ');
  return `- **${d.id}** (${tags}): ${d.summary}`;
}

function fence(lang: string) {
  return lang === 'java' ? 'java' : lang === 'rst' ? 'rst' : 'markdown';
}

export async function callTool(name: string, a: Args, ctx: Ctx): Promise<ToolResult> {
  switch (name) {
    case 'search': {
      const q = str(a, 'query') ?? '';
      const filters: Filters = {
        kinds: str(a, 'kind') ? [str(a, 'kind') as Kind] : undefined,
        api: str(a, 'api'),
        provider: str(a, 'provider'),
      };
      const hits = search(q, filters, int(a, 'limit', 10, 25));
      const results = hits.map(({ doc: d }) => ({
        id: d.id,
        title: d.title,
        url: docUrl(d, ctx.baseUrl),
        kind: d.kind,
        apis: d.apis,
        snippet: d.summary,
      }));
      return text(JSON.stringify({ results }), { results });
    }

    case 'fetch': {
      const d = resolveDoc(str(a, 'id') ?? '');
      const full = await ctx.loadDoc(d.n);
      const out = {
        id: d.id,
        title: d.title,
        text: full.text,
        url: docUrl(d, ctx.baseUrl),
        metadata: {
          kind: d.kind,
          apis: d.apis,
          features: d.features,
          providers: d.providers,
          run: d.run,
          source: d.source,
          tornadovmVersion: manifest.tornadovmVersion,
          ...(d.docsUrl ? { docsUrl: d.docsUrl } : {}),
        },
      };
      return text(JSON.stringify(out), out);
    }

    case 'find_examples': {
      const api = str(a, 'api');
      if (api && !APIS.includes(api)) throw new ToolError(`api must be one of ${APIS.join(', ')}`);
      const kinds: Kind[] = ['example', 'library-example', 'porting-pair'];
      if (a.include_tests === true) kinds.push('test');
      const filters: Filters = { kinds, api, provider: str(a, 'provider'), feature: str(a, 'feature') };
      const limit = int(a, 'limit', 12, 30);
      let hits = search(str(a, 'query') ?? '', filters, limit);
      let note = '';
      if (!hits.length && a.include_tests !== true) {
        hits = search(str(a, 'query') ?? '', { ...filters, kinds: [...kinds, 'test'] }, limit);
        if (hits.length) note = 'No standalone example matched, so these are unit-test excerpts.\n\n';
      }
      if (!hits.length) return text('No examples match these filters. Try fewer filters, or search with a broader query.');
      const body = hits.map(({ doc: d }) => `${line(d)}${d.run[0] ? `\n  Run: \`${d.run[0]}\`` : ''}`).join('\n');
      return text(`${note}${body}\n\nUse get_example with an id to read the code.`, { results: hits.map((h) => h.doc.id) });
    }

    case 'get_example': {
      const d = resolveDoc(str(a, 'id') ?? '');
      const full = await ctx.loadDoc(d.n);
      const head = [
        `# ${d.title}`,
        '',
        d.summary,
        '',
        `- APIs: ${d.apis.join(', ') || 'n/a'}`,
        d.features.length ? `- Features: ${d.features.join(', ')}` : '',
        d.providers.length ? `- Library providers: ${d.providers.join(', ')}` : '',
        d.run.length ? `- Run: ${d.run.map((r) => '`' + r + '`').join(' or ')}` : '',
        `- Source: ${docUrl(d, ctx.baseUrl)} (TornadoVM ${manifest.tornadovmVersion})`,
        '',
      ].filter((l, i, arr) => l !== '' || arr[i - 1] !== '');
      const body = full.language === 'java' ? '```java\n' + full.text.trim() + '\n```' : full.text;
      return text(head.join('\n') + '\n' + body);
    }

    case 'get_porting_pair': {
      const pairs = meta.filter((d) => d.kind === 'porting-pair');
      const k = str(a, 'kernel')?.toLowerCase();
      if (!k) {
        return text(
          `Porting pairs (sequential Java vs TornadoVM) from the TornadoVM benchmark suite:\n\n${pairs.map(line).join('\n')}\n\nCall get_porting_pair with a kernel name to read one.`,
        );
      }
      const d =
        pairs.find((p) => p.id === `porting-pair/${k}`) ??
        pairs.find((p) => p.id.toLowerCase() === `porting-pair/${k}`) ??
        search(k, { kinds: ['porting-pair'] }, 1)[0]?.doc;
      if (!d) throw new ToolError(`No porting pair for "${k}". Available: ${pairs.map((p) => p.id.slice('porting-pair/'.length)).join(', ')}`);
      const full = await ctx.loadDoc(d.n);
      return text(full.text);
    }

    case 'get_execution_api': {
      const topic = str(a, 'topic') ?? '';
      const t = TOPICS[topic];
      if (!t) throw new ToolError(`topic must be one of ${Object.keys(TOPICS).join(', ')}`);
      const parts: string[] = [`# ${topic}: ${t.about}`, `TornadoVM ${manifest.tornadovmVersion}.`, ''];
      parts.push('## API reference', '');
      for (const id of t.api) {
        const d = byId.get(id);
        if (!d) continue;
        const full = await ctx.loadDoc(d.n);
        const body = full.text.length > 3500 ? full.text.slice(0, 3500) + `\n\n[truncated: fetch ${d.id} for the rest]` : full.text;
        parts.push(body.replace(/^# /, '### '), '');
      }
      const docHits = search(t.docs, { kinds: ['doc'] }, 3);
      if (docHits.length) {
        parts.push('## Documentation', '');
        for (const { doc: d } of docHits) {
          const full = await ctx.loadDoc(d.n);
          const body = full.text.length > 2500 ? full.text.slice(0, 2500) + `\n\n[truncated: fetch ${d.id}]` : full.text;
          parts.push(`### ${d.title}`, `Source: ${d.docsUrl ?? docUrl(d, ctx.baseUrl)}`, '', body.replace(/^# .*\n/, ''), '');
        }
      }
      const ex = search(t.docs, { kinds: ['example', 'porting-pair', 'library-example'], feature: t.feature }, 5);
      if (ex.length) parts.push('## Examples that use it', '', ex.map((h) => line(h.doc)).join('\n'), '', 'Read one with get_example.');
      return text(parts.join('\n'));
    }

    case 'get_install': {
      const ins = manifest.install;
      const v = manifest.tornadovmVersion;
      const jdk = str(a, 'jdk') === 'jdk22plus' ? 'jdk22plus' : 'jdk21';
      const os = str(a, 'os');
      const backend = str(a, 'backend');
      const targets = ins.targets.filter((t) => (!os || t.os === os) && (!backend || t.backend === backend));
      if (!targets.length) {
        throw new ToolError(
          `TornadoVM ${v} has no ${backend ?? ''} SDK for ${os ?? 'that platform'}. Available: ${ins.targets.map((t) => `${t.os}/${t.backend}`).join(', ')}`,
        );
      }
      const out: string[] = [`# Install TornadoVM ${v} (${jdk}: ${ins.jdkFamilies[jdk]})`, ''];
      for (const t of targets) {
        const folder = `tornadovm-${v}-${t.backend}`;
        const zip = `tornadovm-${v}-${jdk}-${t.zip}`;
        const url = `https://github.com/beehive-lab/TornadoVM/releases/download/v${v}/${zip}`;
        out.push(`## ${t.os} ${t.arch}, ${t.backend} (${t.devices})`, '');
        if (t.sdkman) out.push('With SDKMAN:', '```bash', `sdk install tornadovm ${v}-${jdk}-${t.backend}`, 'tornado --devices', '```', '');
        out.push(
          'Manual download:',
          '```' + (t.os === 'windows' ? 'bat' : 'bash'),
          ...(t.os === 'windows'
            ? [`curl -L -o ${zip} ${url}`, `tar -xf ${zip}`, `set TORNADOVM_HOME=%cd%\\${folder}`, 'set PATH=%TORNADOVM_HOME%\\bin;%PATH%']
            : [`wget ${url}`, `unzip ${zip}`, `export TORNADOVM_HOME="$(pwd)/${folder}"`, 'export PATH=$TORNADOVM_HOME/bin:$PATH']),
          'tornado --devices',
          '```',
          '',
        );
        const driver = ins.mavenDrivers[t.backend];
        if (driver) {
          out.push(
            'Or as Maven dependencies (no SDK install):',
            '```xml',
            `<dependency><groupId>io.github.beehive-lab</groupId><artifactId>tornado-runtime</artifactId><version>${v}-${jdk}</version></dependency>`,
            `<dependency><groupId>io.github.beehive-lab</groupId><artifactId>${driver}</artifactId><version>${v}-${jdk}</version></dependency>`,
            '```',
            `Run with \`--enable-native-access=ALL-UNNAMED\`${jdk === 'jdk21' ? ' and `--enable-preview`' : ''}.`,
            '',
          );
        }
      }
      out.push('Notes:', ...ins.notes.map((n) => `- ${n}`), '- Full guide: https://tornadovm.readthedocs.io/en/latest/installation.html');
      return text(out.join('\n'));
    }
  }
  throw new ToolError(`Unknown tool: ${name}`);
}
