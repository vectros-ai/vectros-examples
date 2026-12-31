# Vectros examples

Runnable, end-to-end examples for the [Vectros](https://vectros.ai) API — in
**TypeScript, Python, and Java**, plus the **CLI** and the **MCP server**. Each
one talks to the real API and demonstrates a complete workflow: structured
records, document ingestion, hybrid search, grounded RAG, identity and access,
inference, and stored agents and their runs.

These are complete, runnable workflows — not isolated snippets — that you run
against your own account with your own API key.

**Building an app?** Start with [`web-app/`](web-app/): a small, complete web app where people sign up, everyone reads, and only the
owner edits. It has no server. Get your own copy with `npx degit vectros-ai/vectros-examples/web-app my-app`.

The other directories show the API's workflows, one directory for each language or tool. The quickstart below is for those.

## Quickstart

You need a Vectros API key — create one in your dashboard. Then:

```bash
cp .env.example .env
# edit .env: set VECTROS_API_KEY and VECTROS_API_BASE_URL

cd typescript && ./run.sh      # or: python, java, mcp
```

Most examples run with your live API key. Some use your test key or tenant id:
a few (tenant isolation, cross-context isolation) **skip themselves automatically**
when those aren't set, and others **fail** without `VECTROS_LIVE_TENANT_ID` — see
`.env.example` and the TypeScript README's Credentials section.
The TypeScript examples write `org` and `client` scope values, so they register those two namespaces on your account before the first spec runs, when the account does not have them yet (tenant-wide, entity-backed). This needs your root API key; with any other key, register both yourself first (`POST /v1/namespaces`).
The examples that make real, billed agent runs (`runs` and the run part of `concurrent-writes` in
TypeScript, `AgentRunSmokeTest` in Java, `23-agent-run` in the MCP examples) are opt-in: they are skipped unless you set
`VECTROS_SMOKE_RUNS=1`.

## What's here

| Directory | Uses | Run |
|---|---|---|
| [`web-app/`](web-app/) | `@vectros-ai/react` and `@vectros-ai/sdk` (npm) | its [README](web-app/README.md) |
| [`typescript/`](typescript/) | `@vectros-ai/sdk` (npm) | `./run.sh` |
| [`python/`](python/) | `vectros` (PyPI) | `./run.sh` |
| [`java/`](java/) | `ai.vectros:vectros-sdk` (Maven Central) | `./run.sh` |
| [`cli/`](cli/) | `@vectros-ai/cli` | `vectros login`, then `./demo.sh` |
| [`mcp/`](mcp/) | `@vectros-ai/mcp-server` | `./run.sh` |

Each directory has its own README with the details.

## Documentation

Full guides and the API reference: **https://docs.vectros.ai**

## License

[Apache License 2.0](LICENSE).
