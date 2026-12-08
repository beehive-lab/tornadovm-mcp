// End-to-end checks against a running server: `npm run dev` in one terminal, then `npm test`.
// MCP_URL picks another server, e.g. MCP_URL=https://mcp.tornadovm.org/mcp npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';

const URL_ = process.env.MCP_URL ?? 'http://localhost:8787/mcp';
let nextId = 1;

async function rpc(method, params = {}) {
  const res = await fetch(URL_, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-06-18' },
    body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }),
  });
  assert.equal(res.status, 200, `${method}: HTTP ${res.status}`);
  const body = await res.json();
  assert.ok(!body.error, `${method}: ${JSON.stringify(body.error)}`);
  return body.result;
}

const call = async (name, args = {}) => {
  const r = await rpc('tools/call', { name, arguments: args });
  assert.ok(!r.isError, `${name} failed: ${r.content?.[0]?.text}`);
  return r.content[0].text;
};

test('initialize negotiates the protocol and returns instructions', async () => {
  const r = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
  assert.equal(r.protocolVersion, '2025-06-18');
  assert.equal(r.serverInfo.name, 'tornadovm');
  assert.match(r.instructions, /TaskGraph|porting/);
  const unknown = await rpc('initialize', { protocolVersion: '1999-01-01', capabilities: {}, clientInfo: { name: 't', version: '0' } });
  assert.equal(unknown.protocolVersion, '2025-11-25');
});

test('notifications get 202 and GET gets 405', async () => {
  const n = await fetch(URL_, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) });
  assert.equal(n.status, 202);
  const g = await fetch(URL_, { headers: { Accept: 'text/event-stream' } });
  assert.equal(g.status, 405);
});

test('tools/list has the tools ChatGPT needs (search, fetch)', async () => {
  const { tools } = await rpc('tools/list');
  const names = tools.map((t) => t.name);
  for (const n of ['search', 'fetch', 'find_examples', 'get_example', 'get_porting_pair', 'get_execution_api', 'get_install']) assert.ok(names.includes(n), n);
});

test('search finds the CUDA Graph API and returns fetchable ids', async () => {
  const { results } = JSON.parse(await call('search', { query: 'TornadoExecutionPlan withCUDAGraph' }));
  assert.ok(results.length > 0);
  assert.equal(results[0].id, 'api/TornadoExecutionPlan#withCUDAGraph');
  const doc = JSON.parse(await call('fetch', { id: results[0].id }));
  assert.match(doc.text, /withCUDAGraph/);
  assert.match(doc.url, /^https:\/\//);
});

test('find_examples filters by API style', async () => {
  for (const [api, expect] of [
    ['tile-context', /tile\//],
    ['kernel-context', /kernelcontext|KernelContext|example\//],
    ['hybrid', /library-example|hybrid/],
  ]) {
    const t = await call('find_examples', { api, query: 'matrix multiplication' });
    assert.match(t, expect, api);
  }
  const mlx = await call('find_examples', { api: 'hybrid', provider: 'mlx', include_tests: true });
  assert.match(mlx, /mlx/i);
});

test('get_example returns source with a run command', async () => {
  const t = await call('get_example', { id: 'example/compute/BlackScholes' });
  assert.match(t, /```java/);
  assert.match(t, /tornado -m tornado\.examples/);
  assert.match(t, /@Parallel/);
});

const manifest = await fetch(new URL('/manifest.json', URL_)).then((r) => r.json());

test('get_porting_pair lists pairs and returns Java + TornadoVM versions', { skip: !manifest.benchmarkSuite && 'index built without the benchmark suite' }, async () => {
  assert.match(await call('get_porting_pair'), /porting-pair\/sgemm/);
  const t = await call('get_porting_pair', { kernel: 'blackscholes' });
  assert.match(t, /Sequential Java version/);
  assert.match(t, /TornadoVM version/);
  assert.match(t, /TaskGraph/);
});

test('get_execution_api covers every topic', async () => {
  const { tools } = await rpc('tools/list');
  const topics = tools.find((t) => t.name === 'get_execution_api').inputSchema.properties.topic.enum;
  for (const topic of topics) {
    const t = await call('get_execution_api', { topic });
    assert.match(t, /## API reference\n\n###/, `${topic} has no API reference section`);
  }
});

test('get_install knows the HIP SDK and rejects missing combinations', async () => {
  assert.match(await call('get_install', { os: 'linux', backend: 'hip' }), /sdk install tornadovm \d+\.\d+\.\d+-jdk21-hip/);
  const r = await rpc('tools/call', { name: 'get_install', arguments: { os: 'macos', backend: 'cuda' } });
  assert.equal(r.isError, true);
});

test('resources list and read', async () => {
  const { resources } = await rpc('resources/list');
  assert.ok(resources.some((r) => r.uri === 'tornadovm://doc/api%2FTornadoExecutionPlan'));
  const { contents } = await rpc('resources/read', { uri: 'tornadovm://doc/api%2FTaskGraph' });
  assert.match(contents[0].text, /TaskGraph/);
});

test('unknown documents give a helpful tool error', async () => {
  const r = await rpc('tools/call', { name: 'fetch', arguments: { id: 'example/nope/Missing' } });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /No document/);
});
