// MCP over Streamable HTTP, stateless: every POST carries one JSON-RPC message (or a batch) and
// gets a JSON response. The server keeps no sessions and offers no server-to-client stream.

import { byId, manifest, meta } from './data';
import { callTool, docUrl, ToolError, TOOLS, type Ctx } from './tools';

export const SUPPORTED_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
export const SERVER_VERSION = '0.1.0';

const INSTRUCTIONS = `TornadoVM runs Java code on GPUs and other accelerators (NVIDIA via CUDA/OpenCL, AMD via HIP/OpenCL, Intel via OpenCL, Apple Silicon via Metal). This server holds the TornadoVM ${manifest.tornadovmVersion} documentation, API reference, examples and tests, and Java-vs-TornadoVM porting pairs.

How to use it:
- To turn a Java loop or method into TornadoVM code: call get_porting_pair (list, then the closest kernel) for a template, find_examples for the API you need, and get_execution_api for the TaskGraph / TornadoExecutionPlan setup.
- Choosing an API: loop-parallel (@Parallel/@Reduce on for loops) for most data-parallel loops; kernel-context (KernelContext) when you need thread ids, local memory or barriers; tile-context (TileContext) for tiled GEMM/attention-style kernels and tensor cores; hybrid (TaskGraph.libraryTask) to call cuBLAS, cuDNN, cuFFT, cuSPARSE, CUTLASS, NCCL, Apple MLX, CLBlast or their HIP equivalents next to JIT-compiled tasks.
- Kernels use TornadoVM's off-heap types (FloatArray, IntArray, HalfFloatArray, Matrix2DFloat...) instead of Java arrays, and cannot allocate objects, throw exceptions or recurse.
- For anything else: search, then fetch the ids it returns. Cite the URLs you used. get_install covers installation.`;

type Json = Record<string, unknown>;
interface RpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method?: string;
  params?: Json;
}

const ok = (id: RpcRequest['id'], result: unknown) => ({ jsonrpc: '2.0', id, result });
const err = (id: RpcRequest['id'], code: number, message: string) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

// Documents offered as browsable resources; everything else is reachable through the template.
const FEATURED = [
  'api/TaskGraph',
  'api/ImmutableTaskGraph',
  'api/TornadoExecutionPlan',
  'api/KernelContext',
  'api/TileContext',
  'api/GridScheduler',
  'api/DataTransferMode',
  'api/FloatArray',
  'install/sdks',
];

const uriOf = (id: string) => `tornadovm://doc/${encodeURIComponent(id)}`;

/** Handles one JSON-RPC message; returns undefined for notifications and responses. */
export async function handle(msg: RpcRequest, ctx: Ctx): Promise<unknown | undefined> {
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    // A response from the client (we never send requests) or garbage.
    if (msg && ('result' in msg || 'error' in msg)) return undefined;
    return err(msg?.id ?? null, -32600, 'Invalid JSON-RPC request');
  }
  const isNotification = msg.id === undefined;
  if (isNotification) return undefined;
  const p = (msg.params ?? {}) as Json;

  try {
    switch (msg.method) {
      case 'initialize': {
        const asked = typeof p.protocolVersion === 'string' ? p.protocolVersion : '';
        return ok(msg.id, {
          protocolVersion: SUPPORTED_VERSIONS.includes(asked) ? asked : SUPPORTED_VERSIONS[0],
          capabilities: { tools: { listChanged: false }, resources: { listChanged: false, subscribe: false } },
          serverInfo: {
            name: 'tornadovm',
            title: 'TornadoVM',
            version: SERVER_VERSION,
            description: `TornadoVM ${manifest.tornadovmVersion} docs, examples and porting guidance for GPU-accelerated Java`,
            websiteUrl: 'https://www.tornadovm.org',
          },
          instructions: INSTRUCTIONS,
        });
      }
      case 'ping':
        return ok(msg.id, {});
      case 'tools/list':
        return ok(msg.id, { tools: TOOLS });
      case 'tools/call': {
        const name = String(p.name ?? '');
        if (!TOOLS.some((t) => t.name === name)) return err(msg.id, -32602, `Unknown tool: ${name}`);
        try {
          return ok(msg.id, await callTool(name, (p.arguments ?? {}) as Json, ctx));
        } catch (e) {
          if (e instanceof ToolError) return ok(msg.id, { content: [{ type: 'text', text: e.message }], isError: true });
          throw e;
        }
      }
      case 'resources/list': {
        const resources = [
          { uri: 'tornadovm://manifest', name: 'manifest', title: 'Index manifest', description: 'Versions, sources and document counts of this index.', mimeType: 'application/json' },
          ...FEATURED.map((id) => byId.get(id))
            .filter((d) => d !== undefined)
            .map((d) => ({ uri: uriOf(d.id), name: d.id, title: d.title, description: d.summary, mimeType: 'text/markdown' })),
        ];
        return ok(msg.id, { resources });
      }
      case 'resources/templates/list':
        return ok(msg.id, {
          resourceTemplates: [
            {
              uriTemplate: 'tornadovm://doc/{id}',
              name: 'document',
              title: 'TornadoVM document',
              description: 'Any document by id (ids come from the search and find_examples tools).',
            },
          ],
        });
      case 'resources/read': {
        const uri = String(p.uri ?? '');
        if (uri === 'tornadovm://manifest') {
          const { install: _install, ...m } = manifest;
          return ok(msg.id, { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(m, null, 2) }] });
        }
        const id = uri.startsWith('tornadovm://doc/') ? decodeURIComponent(uri.slice('tornadovm://doc/'.length)) : '';
        const d = byId.get(id);
        if (!d) return err(msg.id, -32002, `Resource not found: ${uri}`);
        const full = await ctx.loadDoc(d.n);
        return ok(msg.id, {
          contents: [{ uri, mimeType: full.language === 'java' ? 'text/x-java' : 'text/markdown', text: `Source: ${docUrl(d, ctx.baseUrl)}\n\n${full.text}` }],
        });
      }
      case 'prompts/list':
        return ok(msg.id, { prompts: [] });
      case 'logging/setLevel':
        return ok(msg.id, {});
      case 'completion/complete':
        return ok(msg.id, { completion: { values: [], hasMore: false } });
      default:
        return err(msg.id, -32601, `Method not found: ${msg.method}`);
    }
  } catch (e) {
    console.error('MCP error', msg.method, e);
    return err(msg.id, -32603, 'Internal error');
  }
}

export const counts = () => ({ documents: meta.length, version: manifest.tornadovmVersion });
