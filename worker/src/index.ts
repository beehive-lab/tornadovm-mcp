import { byId, manifest, type Doc } from './data';
import { handle, SERVER_VERSION } from './mcp';
import { docUrl, type Ctx } from './tools';

export interface Env {
  ASSETS: Fetcher;
  /** Public origin of this server, e.g. https://mcp.tornadovm.org (defaults to the request origin). */
  PUBLIC_BASE_URL?: string;
}

const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, Authorization, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID',
  'Access-Control-Expose-Headers': 'Mcp-Session-Id, Mcp-Protocol-Version',
  'Access-Control-Max-Age': '86400',
};

const json = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...CORS, ...extra } });

// Documents read in this isolate; the index is immutable per deployment, so they never go stale.
const cache = new Map<number, Doc>();
function loader(env: Env) {
  return async (n: number): Promise<Doc> => {
    const hit = cache.get(n);
    if (hit) return hit;
    const res = await env.ASSETS.fetch(new Request(`https://assets.invalid/d/${n}.json`));
    if (!res.ok) throw new Error(`asset d/${n}.json: ${res.status}`);
    const doc = (await res.json()) as Doc;
    if (cache.size > 300) cache.delete(cache.keys().next().value as number);
    cache.set(n, doc);
    return doc;
  };
}

async function mcp(request: Request, ctx: Ctx): Promise<Response> {
  if (request.method === 'GET' || request.method === 'DELETE') {
    // No server-initiated stream and no sessions to end.
    return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'POST, OPTIONS', ...CORS } });
  }
  if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'POST, OPTIONS', ...CORS } });
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400);
  }
  if (Array.isArray(body)) {
    const replies = (await Promise.all(body.map((m) => handle(m, ctx)))).filter((r) => r !== undefined);
    return replies.length ? json(replies) : new Response(null, { status: 202, headers: CORS });
  }
  const reply = await handle(body as never, ctx);
  return reply === undefined ? new Response(null, { status: 202, headers: CORS }) : json(reply);
}

function landing(base: string): Response {
  const body = `TornadoVM MCP server ${SERVER_VERSION}
Index: TornadoVM ${manifest.tornadovmVersion}, ${manifest.documents} documents, built ${manifest.builtAt}

Connect an AI assistant to: ${base}/mcp  (Streamable HTTP, no sign-in)

  Claude:       Settings > Connectors > Add custom connector > ${base}/mcp
  Claude Code:  claude mcp add --transport http tornadovm ${base}/mcp
  ChatGPT:      turn on Developer mode, then add a connector with the URL ${base}/mcp

https://www.tornadovm.org
`;
  return new Response(body, { headers: { 'Content-Type': 'text/plain; charset=utf-8', ...CORS } });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const base = (env.PUBLIC_BASE_URL ?? url.origin).replace(/\/$/, '');
    const ctx: Ctx = { loadDoc: loader(env), baseUrl: base };

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

    if (url.pathname === '/mcp' || url.pathname === '/mcp/') return mcp(request, ctx);

    if (url.pathname === '/' && request.method === 'GET') return landing(base);

    if (url.pathname === '/manifest.json') {
      const { install: _install, ...m } = manifest;
      return json(m, 200, { 'Cache-Control': 'public, max-age=300' });
    }

    // A readable page for every document, so ids without a public source (benchmark suite) have a URL.
    if (url.pathname.startsWith('/doc/')) {
      const id = decodeURIComponent(url.pathname.slice('/doc/'.length));
      const d = byId.get(id);
      if (!d) return new Response('Not found', { status: 404, headers: CORS });
      const full = await ctx.loadDoc(d.n);
      const head = `${d.title}\nTornadoVM ${manifest.tornadovmVersion} · ${d.kind}${d.url ? ` · source: ${docUrl(d, base)}` : ''}\n\n`;
      return new Response(head + full.text, {
        headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600', ...CORS },
      });
    }

    // Clients probe for OAuth metadata; a 404 tells them this server needs no sign-in.
    return new Response('Not found', { status: 404, headers: CORS });
  },
} satisfies ExportedHandler<Env>;
