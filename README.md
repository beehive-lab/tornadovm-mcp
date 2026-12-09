# TornadoVM MCP server

A remote [Model Context Protocol](https://modelcontextprotocol.io) server that gives AI assistants
(Claude, ChatGPT, Grok and any other MCP client) what they need to write TornadoVM code:
the documentation, the API reference of `TaskGraph`, `ImmutableTaskGraph` and
`TornadoExecutionPlan`, runnable examples for every programming API, library-task programs
(cuBLAS, cuDNN, cuFFT, CUTLASS, NCCL, Apple MLX, CLBlast and the HIP equivalents), unit tests, and
sequential-Java-vs-TornadoVM porting pairs from the benchmark suite.

It is read-only, needs no sign-in, and stores nothing about the people who use it.

## Connect

| Client | How |
|---|---|
| Claude | Settings → Connectors → Add custom connector → `https://mcp.tornadovm.org/mcp` |
| Claude Code | `claude mcp add --transport http tornadovm https://mcp.tornadovm.org/mcp` |
| ChatGPT | Turn on Developer mode, then add a connector with the URL `https://mcp.tornadovm.org/mcp` |
| Others | Streamable HTTP endpoint `https://mcp.tornadovm.org/mcp`, no authentication |

## Tools

| Tool | What it returns |
|---|---|
| `search` | Ranked documents for a query, filterable by kind, API (`loop-parallel`, `kernel-context`, `tile-context`, `hybrid`, `core`) and library provider |
| `fetch` | Full text of a document by id (with `search`, what ChatGPT connectors and deep research need) |
| `find_examples` | Runnable examples by API style, topic, provider or execution-plan feature, with run commands |
| `get_example` | Source of an example, library-task program, unit test or porting pair, with its run command |
| `get_porting_pair` | The same kernel as sequential Java and as TornadoVM, with validation |
| `get_execution_api` | Reference, docs and examples for a part of the host API: task graphs, transfer modes, execution plans, grids, devices, CUDA Graphs, persist/consume, profiling, warm-up, debugging, memory, batches |
| `get_install` | SDKMAN, download and Maven instructions for an OS and backend |

Every document is also a resource (`tornadovm://doc/{id}`) and a plain-text page (`/doc/{id}`).

## How it works

```
TornadoVM @ release tag ─┐                         ┌─ data/bundle.mjs   search metadata + BM25 postings (in the worker)
                         ├─ indexer/build-index ───┤
benchmark suite @ main ──┘                         └─ data/assets/d/*.json   full text (static assets)
                                                              │
                                   Cloudflare Worker (worker/src) ── POST /mcp (JSON-RPC, stateless)
```

- The indexer reads files with `git show` at the given refs, so it never depends on a working tree.
- It indexes the examples, the native-library programs, unit tests (one document per `@Test`
  method, with the kernels it calls), the public API of `tornado-api` and the library facades,
  `docs/source/*.rst`, the Markdown guides, the changelog, `config/install.json`, and the
  benchmark suite's Java/TornadoVM pairs.
- Each document is tagged with the APIs, execution-plan features and library providers it uses.
- The worker answers MCP over Streamable HTTP without sessions; search is BM25 with a few
  synonym expansions for everyday phrasing.

## Develop

Needs Node 22.18+ (24 recommended) and local clones of TornadoVM and the benchmark suite next to this repository.

```bash
npm install
npm run index -- --tag v8.2.0          # writes data/
npm run dev                            # http://localhost:8787/mcp
npm test                               # end-to-end tests against the dev server
npx @modelcontextprotocol/inspector    # optional: browse the tools interactively
```

Indexer options: `--tornadovm <path>`, `--tag <tag>`, `--benchmarks <path>`,
`--benchmarks-ref <ref>` (default `origin/main`), `--no-benchmarks`, `--out <dir>`.

## Release

`.github/workflows/deploy.yml` rebuilds the index, tests the worker and deploys it. It runs on
each TornadoVM release: once the SDKs are on GitHub and SDKMAN, TornadoVM's
`publish-archives-to-sdkman.yml` sends a `tornadovm-release` repository dispatch with the new
tag. You can also start it by hand (`gh workflow run deploy.yml -f tag=v8.2.0`, or from the
Actions tab). The triggers for pushes and pull requests are in the file, commented out.

When a release adds or retires an SDK, update `config/install.json` before the release, since
the automatic rebuild uses it as it is.

## License

Apache License 2.0. The indexed TornadoVM sources and documentation are Apache 2.0 as well.
