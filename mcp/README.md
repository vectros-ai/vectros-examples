# Vectros MCP server examples

These examples exercise the official Vectros MCP server,
[`@vectros-ai/mcp-server`](https://www.npmjs.com/package/@vectros-ai/mcp-server),
which exposes the Vectros API as [Model Context Protocol](https://modelcontextprotocol.io/)
tools for agentic use. Each example launches the published server, speaks MCP
over stdio (one example uses HTTP on local loopback ports), and exercises a tool
against your tenant.

## Run them

```bash
cp ../.env.example ../.env   # set VECTROS_API_KEY and VECTROS_API_BASE_URL
./run.sh                     # every example
```

`run.sh` runs the published server via `npx` (no local build) and drives it with
the MCP client. Requires Node.js ≥ 20.

## What the examples cover

The handshake and tool catalog; `hybrid_search`; `rag_ask` and `document_ask`
(streaming, with progress notifications); `document_ingest` (text and file) and
`document_query`; the record lifecycle (`record_create` → `record_get` →
`record_query` → `record_update` → `record_delete`); `record_batch_write` (both commit
modes, and the all-items-failed shape the endpoint answers `200` for); `record_query`'s
`folderId` and account-wide `recent` list modes; folder CRUD; `list_schemas`,
`lookup_principal`, `version_history`, and `current_identity`; and the agent tools
(`agent_list`, `agent_run` with a budget, `run_get`; `agent_run` makes a real, billed run, so it is skipped unless you set `VECTROS_SMOKE_RUNS=1`) against an agent the example stores
and removes itself. The protocol-eras example serves the tools over HTTP, from the
`vectros-mcp-server-http` binary and from the hosted entry point
(`handleHostedMcpRequest`) with a connector identity and a tool filter, and checks
that clients of the 2025 and the 2026-07-28 MCP protocol revisions see the same
tools.

The examples need `@vectros-ai/mcp-server` 1.1.0 or later: the list-schemas example expects the short index that this
version returns; the protocol-eras example calls the server with both the 2025 and the 2026-07-28 MCP protocol revisions
and passes the hosted entry point a connector identity; the query-parity example sends `hybrid_search` the `stopwords` argument; and the handshake example expects the
full list of 27 tools. `run.sh` runs the latest published version; set `VECTROS_MCP_SMOKE_PACKAGE` (for example
`@vectros-ai/mcp-server@1.1.0`) to run another.

## Using the server with your own MCP client

Point any MCP client (e.g. Claude Desktop or Claude Code) at the published
server:

```json
{
  "mcpServers": {
    "vectros": {
      "command": "npx",
      "args": ["-y", "@vectros-ai/mcp-server"],
      "env": {
        "VECTROS_API_KEY": "ssk_live_…",
        "VECTROS_API_BASE_URL": "https://api.vectros.ai"
      }
    }
  }
}
```

The Vectros CLI can write this configuration for you. Sign in with `vectros login`, then run
`vectros bootstrap --tenant live --client code` (or `--client desktop`). It stores a scoped
key in the CLI's keyring and adds the server to your MCP client's config. Keep the CLI installed: the server
reads the key through it. See the `cli/` example.
