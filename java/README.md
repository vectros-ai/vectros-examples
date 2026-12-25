# Vectros Java examples

End-to-end examples for the Vectros API using the official Java SDK,
[`ai.vectros:vectros-sdk`](https://central.sonatype.com/artifact/ai.vectros/vectros-sdk).
They drive the published SDK against the live API and demonstrate the core
request/response patterns.

## Run them

```bash
cp ../.env.example ../.env   # set VECTROS_API_KEY and VECTROS_API_BASE_URL
./run.sh                     # every example
```

`run.sh` uses the vendored Maven wrapper (`./mvnw`) — no global Maven install
needed — and resolves the SDK from Maven Central. Requires a JDK 21+ on
`JAVA_HOME`.

## What each example shows

| Example | Demonstrates |
|---|---|
| `AuthSmokeTest` | Health check + scoped-token mint and enforcement. |
| `ChatSmokeTest` | Streaming inference — the SSE event sequence of a chat, a RAG answer and a question about one document. |
| `AgentRunSmokeTest` | Starts a stored agent with `POST /v1/runs` and reads the run's events to the end. **It is opt-in:** it is skipped unless you set `VECTROS_SMOKE_RUNS=1`. It makes a real, billed run and needs agent runs switched on for your account by its owner (it uses `VECTROS_RUN_SMOKE_API_KEY` when set, otherwise `VECTROS_API_KEY`). |
| `CompositeLookupSmokeTest` | A lookup declared over several fields at once (`fieldNames` + the array-typed `values` parameter), including a value containing a comma to prove it survives as one leg rather than being split. |
| `EnvelopeSmokeTest` | The uniform `{ data, nextCursor }` list envelope and cursor paging. |
| `ErrorContractSmokeTest` | The error contract — asserting structured error bodies. |
| `CrossContextSmokeTest` | App-context data isolation within a tenant. |
| `AccessProfilesSmokeTest` | The `profiles:c/u/d` principal-qualifier axis — a literal `usr_<id>`, or the `self` sentinel. |
| `CapabilitiesSmokeTest` | `granted_capabilities` on a scope clause: named platform capabilities that reach across a partition boundary, which `allowed_actions` cannot express. |
| `NamespacesSmokeTest` | Namespace placement (tenant-wide vs context-owned, fixed at registration) and namespace membership. |
| `IssuersTokenExchangeSmokeTest` | The trusted BYO-IdP issuer registry and RFC 8693 token exchange. |
| `LogsSmokeTest` | `delegationChain` on `GET /v1/admin/logs` entries — present on delegate-minted traffic, null on ordinary traffic. |
| `ScriptsSmokeTest` | The newest version of a script (one script, with its source) and the list of its versions (a page). An unknown name answers `404`. |
| `SseCommentFramesTest` | A streamed chat answer that carries SSE comment lines (lines starting with a colon) yields the same events as the same stream without them. Makes no API calls; `run.sh` still needs both variables set, and any placeholder value works. |
| `StreamToleranceTest` | What this SDK's stream decoder does with an event type or field it does not know, keepalive comment lines, a frame that is not valid JSON or not an object, a connection cut mid-frame, and frames split across network writes, for chat, RAG and document ask. The recorded streams are the TypeScript example's (`../typescript/fixtures/sse-tolerance/`) and are not in this directory, so here the test reports one skip; copy them to `../fixtures/sse-tolerance/` to run it. A local server stands in for the API, so it makes no API calls; `run.sh` still needs both variables set, and any placeholder value works. |
| `ScopeTypesTest` | A `data_scope` takes a list of values with `null` among them, and that the fields of a public record hold any JSON value. Makes no API calls; `run.sh` still needs both variables set, and any placeholder value works. |

`CrossContextSmokeTest` needs `VECTROS_LIVE_TENANT_ID` and is skipped when it's unset (see
`../.env.example`). `CapabilitiesSmokeTest` and `LogsSmokeTest` need it too and **fail** rather
than skip without it — set it before running the full suite. The rest run with just your API key.

## Pinning a version

The SDK version is set in `pom.xml` (`<vectros.sdk.version>`). Bump it to use a
newer release.
