# Vectros TypeScript examples

End-to-end examples for the Vectros API using the official TypeScript SDK,
[`@vectros-ai/sdk`](https://www.npmjs.com/package/@vectros-ai/sdk). Each spec is
a real, runnable workflow with production-grade error handling, async patterns,
and cleanup.

## Run them

```bash
cp ../.env.example ../.env     # set VECTROS_API_KEY and VECTROS_API_BASE_URL
./run.sh                       # every example
./run.sh tests/search.spec.ts  # just one
```

`run.sh` installs the dependencies (including the published SDK, at the version range in
`package.json`) and runs the suite with [Jest](https://jestjs.io/).

Requires Node.js ≥ 20.

## What each example shows

Every spec in `tests/` is listed here. They run independently — read one on its own, or
`./run.sh tests/<name>.spec.ts` to watch it work.

**Records**

| Example | Demonstrates |
|---|---|
| `records` | Full record lifecycle, the three search modes, lookup fields, version history. |
| `records-batch` | `POST /v1/records/batch` — both commit modes, and the difference: `best_effort` commits each item independently, `all_or_nothing` writes nothing if any item fails. |
| `records-aggregate` | `POST /v1/records/aggregate`: a count, `sum`/`min`/`max`/`avg` and a grouped count over a type or a lookup match, computed on the server. The count equals paging the lookup; the figures are exact; a call stopped by `maxExamined` is a lower bound whose `nextCursor` continues to the exact total; a cursor reused with a different match and a sensitive `groupBy` are refused. |
| `records-set-if` | Conditional set: of several workers that claim one record at the same time, exactly one wins; the others get a `409`: `SET_IF_CONDITION_NOT_MET`, or under heavy contention `VERSION_CONFLICT`. Needs API 1.1.0 or later. |
| `records-delete-if` | Conditional delete: a record is deleted only while it still meets its condition; otherwise `409` `DELETE_IF_CONDITION_NOT_MET`. Needs API 1.1.0 or later. |
| `records-archive` | The record `ARCHIVED` lifecycle — a soft retraction from search and RAG that keeps the record retrievable by id. |
| `records-restore` | Undoing a change with version history: `restoreRecordVersion` puts a record's payload back to what it was before one update, and the record keeps its id. |
| `records-masked-update` | Reading a record, changing one field and writing it back with a credential that sees a sensitive value as `[redacted]`: the stored value is kept. |
| `records-update-consistency` | An update makes the new content searchable and the old content stops surfacing — no window where search shows stale or missing content. |
| `records-tiering-safety` | Payload tiering: once a payload is externalized, list and lookup return only the inline projection — and the guard that stops a `PUT` truncating what it did not read. |
| `records-ttl` | The write-time contract for an absolute record TTL (`expiresAt`): the opt-in gate, the minimum floor, rejection of a malformed value, and that setting or extending an expiry is never dropped as a no-op. The reap itself runs on a schedule, so no test observes the deletion. |
| `patch` | RFC-7386 merge-PATCH: partial update, optimistic-lock conflicts. |
| `instant-field` | The `instant` field type: a value in any offset is stored and returned in UTC, an offset-less value is a `400`, and lookups and search range filters compare by time. |
| `public-list-by-lookup` | An anonymous list of a public type by a lookup field it publishes: only the published records of that value, never a private field. Needs public access on and a public budget. |
| `array-item-limits` | `validation.maxItems` on an `array` field: over the limit is a `400`, at the limit succeeds, a record stored over it is still updatable. |
| `type-fidelity` | A schema's declared field types survive the full round trip, and a partial update never trips a type error on a field it did not touch. |
| `composite-lookup` | A lookup declared over several fields at once (`fieldNames` + the `field=a,b` / `values` query form), including the partial-tuple grouping behavior, the `sortFrom`/`sortTo` sort-key window, and the array-typed `values` parameter's encoding. |
| `public-view-projection` | A record type whose `publicView` lists some of its fields: the record's public view holds only those, and archiving unpublishes it. Set `PUBLIC_VIEW_ERASURE_CHECK=1` to also check erasure (20 to 25 minutes). Needs the account's public access turned on by the account owner. |
| `lookup-addition` | Adding a lookup to a type that already has records: a record written before the lookup is found by it after its next write. A schema backfill does the same; this example only makes a dry run of one, to show its price. Needs API 1.1.0 or later. |
| `public-filter-only-search` | An anonymous search with a filter and no `q` lists the published records that match: never a draft, the same records in the same order when paged, and an `array` element match. Needs public access on, a public budget, and public text search allowed by the account owner. |
| `public-instant-filters` | An anonymous search filters an `instant` field by an exact moment, by a range (a day runs from its first millisecond to its last) and by a set, in every search mode the type offers. Needs public access on, a public budget, and public text, semantic and hybrid search allowed by the account owner. |
| `public-search-sort` | An anonymous search ordered by a field: ascending and descending, records without a value last, the same order on every page. Needs public access on, a public budget, and public text search allowed by the account owner. |
| `public-search` | An anonymous search with a publishable key finds a published record by a word in a public field, serves only the public fields, and refuses a forged key. Needs public access on, a public budget, and public text search allowed by the account owner. |
| `public-token-required` | Browser keys that require a signed token: requests without a valid token are refused, and the token's filters narrow a read and a list. Needs API 1.1.0 or later, and the account's public access turned on, with a public budget. |
| `public-media-asset` | The `asset` and `assets` field types and their refusals. Needs the account's public access turned on by the account owner. |
| `public-view-geo-precision` | A projection public view with a `geo` field published `exact` and on a 1000 m grid, and the precision refusals. Opt-in (`GEO_SEARCH_CHECK=1`); needs public access turned on and geo fields enabled for the account. |

**Documents & folders**

| Example | Demonstrates |
|---|---|
| `documents-text` / `documents-upload` | Text ingest and the presigned-URL upload handshake. `documents-upload` needs API 1.1.0 or later. |
| `documents-ocr` | Text read from scanned PDF pages (OCR). Each page read is charged; can take several minutes. Needs API 1.1.0 or later. |
| `documents-ask` | Streaming single-document Q&A. |
| `documents-archive` | The document `ARCHIVED` lifecycle and the de-index contract, including re-asserting an archive on an item that had been written back into the index. |
| `documents-reupload` | Replacing a file on an existing document by `externalId`, without re-sending `indexMode`. |
| `documents-storetext` | The `storeText` retention choice, fixed at ingest: keep the extracted text, or discard it once indexing completes. |
| `documents-filterable-projection` | Which schema-bound payload fields become `?filters=` targets — a field is a filter target because it was declared `filterable`, not because it happens to be short. |
| `folders` | Folder hierarchy and protection rules. |
| `documents-untyped-externalid` | An `externalId` needs a `schemaId`: without one the request is a `400`, unless it also passes `confirmUntyped`; the file-upload route follows the same rule. |
| `documents-hostile-file` | A zip bomb ends `SKIPPED` with `extraction.outcome: UNREADABLE`, while the files uploaded beside it are indexed. |
| `public-media-profile` | A `fileProfile: PUBLIC_MEDIA` document type, the refusals it adds, and an upload bound to its declared `size` and type. |
| `external-id-collision` | An `externalId` cannot be moved onto a slot another document or entity already holds. |
| `upload-price` | The upload price and its refusals: a file whose text is read is charged by size (100 milli-credits up to 1,000,000 bytes, 20 more for each further million or part of one), an image is stored for a flat 100 milli-credits, and an upload over 51,000,000 bytes that declares a document format or leaves its type unknown is refused before any bytes are sent. It checks exact upload counts and charges, so it fails if anything else uploads files to the same account while it runs. |

**Search & inference**

| Example | Demonstrates |
|---|---|
| `search` | Cross-content hybrid search, pagination (`hasMore`, the full 1–100 `limit` range), unique-document dedup, `externalId` on hits, and `textScore` in `TEXT` mode. |
| `search-field-order` | Ordering search results by a `number` or `date` field (`sortBy`, `order`), records without a value last, and the refusals. |
| `search-one-row-per-record` | A record created and written again at once is one search result row. |
| `null-sentinel-search` | The null sentinel in a search scope clause: adding `null` to a `data_scope` value list additionally reaches owner-less (tenant-level) rows, without widening past what the caller could already read — proven on both the text and the vector engine. |
| `schema-reserved-fields` | The field ids a schema may not declare `filterable` — the platform's own search-index metadata keys — and where that check deliberately stops. |
| `chat` / `rag` | Streaming inference and grounded RAG over your corpus; RAG's `search.limit` is bounded to 1–100. `rag` needs API 1.1.0 or later. |
| `stream-tolerance` | What this SDK's stream decoder does with a stream it did not expect, for chat, RAG and document ask: an event type or a field it does not know, an unknown event where `done` would be, keepalive comment lines, a frame that is not valid JSON or not an object, a connection cut mid-frame, and frames split across network writes (so a multi-byte character arrives in two pieces). The outcome of each case is pinned — which events are delivered and whether the call throws — and it differs between the TypeScript, Python and Java SDKs, so write your stream loop to handle them. It replays the streams in `fixtures/sse-tolerance/` through a local server, so it makes no API calls; `run.sh` still needs both variables set, and any placeholder value works. |
| `provider-alias` | A `providerAlias` the tenant has not configured is refused with a `403` that names the alias, on chat, RAG and document ask. |
| `models` | The current model catalog, the retired aliases it no longer lists, plan gating and per-region pricing. |
| `search-created-before-edit` | `createdBefore` filters on when content was created, not when it was last indexed: a record created before the bound and edited more than a minute after it is still returned by a keyword search. |
| `search-stemming` | A keyword search also matches other forms of a word: an `AND` search for `invoice` finds a record that says `invoicing`, the same search with `stemming: false` does not, and a `PHRASE` search matches the stemmed words in order. |

**Scripts & triggers**

| Example | Demonstrates |
|---|---|
| `scripts-execute` | `POST /v1/scripts/execute` — push a stored script, run it as one atomic transaction, and read back what it created. The reference example for composing several writes into one call. |
| `scripts-execute-time-limit` | The 25-second limit of `POST /v1/scripts/execute`: a script that runs for about 23.5 s answers `200`, and one that would run longer than the limit is stopped and answers `504` with `errorCode` `TIMEOUT`. Takes a few minutes. |
| `scripts-triggers` | Storing script versions (`/v1/scripts`), declaring the rules that run them (`/v1/triggers`), and the failure surface (`GET /v1/trigger-failures`). |
| `trigger-schedule` | A trigger rule with a `schedule`: what it accepts and refuses, pausing and resuming, and a real scheduled run (up to 8 minutes). Needs API 1.1.0 or later. |
| `trigger-firing` | A declared rule actually fires: a record write on a triggers-enabled schema dispatches its script asynchronously under the rule's own grant. Also that a chain is bounded: a rule whose script writes a record that fires it again recurses a few times and stops, with no failure recorded. A failed run is started again once its script is fixed (API 1.1.0 or later). |
| `migrations` | `/v1/migrations`: a stored script runs over the records a type already has, in batches. A dry run changes nothing; a record the script cannot finish with is listed as a failure while the rest go on; `failuresOf` walks only those again. Needs API 1.1.0 or later. |
| `triggers-projection` | The declare-time half of a rule's field projection — which fields a rule may name in `fields`, and why. |
| `triggers-input-cap` | The 224 KB ceiling on a trigger's projected input, and the `INPUT_TOO_LARGE` failure that names the size and the limit. |

**Agents & runs**

| Example | Demonstrates |
|---|---|
| `agents` | The stored-agent lifecycle on `/v1/agents`: a create fills in the documented defaults at version 1, and a second create of the same name returns the existing agent unchanged; `?upsert=true` writes a new version only when the definition differs; `PUT` writes the next version, a stale `expectedVersion` is a `409`, and earlier versions stay readable with `?version=N`; a tool outside the catalog, a write tool without `allowWrites`, and a budget below the minimum are each a `400`; retire, restore and purge; a definition at the 32,000-character prompt limit stores; an unknown id is a `404`. It starts no run and spends nothing. |
| `runs` | A stored agent with one read-only tool runs end to end through `POST /v1/runs`: the event stream carries a `tool.completed` event and ends with one terminal `run.completed`, and the settled charge is non-zero, within the run's cap, and the same on the stream and on `GET /v1/runs/{id}`. A repeated `Idempotency-Key` starts nothing, cancelling a run that has already ended changes nothing, and an unknown run id is a `404`. One run is read through the SDK client (`sdk.agents.createRun`) instead of raw HTTP. **It is opt-in:** it is skipped unless you set `VECTROS_SMOKE_RUNS=1`. It makes a real, billed run (a few hundredths of a cent), needs agent runs switched on for your account by its owner, and its charge checks assume a prepaid inference balance (use the key of a prepaid tenant) (it uses `VECTROS_RUN_SMOKE_API_KEY` when set, otherwise `VECTROS_API_KEY`); `VECTROS_SMOKE_AGENT_MODEL` picks the model; `VECTROS_SMOKE_RUN_CONCURRENCY` sets how many runs start at once. Needs API 1.1.0 or later. |
| `concurrent-writes` | Many writes of one account at the same moment are queued, not refused: twenty concurrent script executions all commit and are counted in `GET /v1/usage`, and a burst of run starts beside chat calls is held to the account's concurrent-run cap (a per-user cap of 1 to 5; with a higher one the run part warns and checks nothing). The run part makes real, billed runs and is skipped unless you set `VECTROS_SMOKE_RUNS=1`. |
| `run-burst.unit` | An offline check of how `concurrent-writes` judges a burst; it calls no API. |

**Identity, access & auth**

| Example | Demonstrates |
|---|---|
| `auth` | Health check + scoped-token mint and enforcement, including the `data_scope` placement matchers (`${{ under.self.scope.<namespace> }}`, the `"*"` dimension wildcard). |
| `identity` | Users and namespaced identity entities (`org`/`client`); parent ownership via `scopes`; `externalId` idempotency. |
| `access-profiles` | Role and access-profile CRUD, the inline-`scopes`-vs-`roleId` XOR, and the `profiles:c/u/d` principal qualifier. |
| `capabilities` | `granted_capabilities` on a scope clause — named platform capabilities that reach across a partition boundary, which `allowed_actions` cannot express. |
| `scope-qualifier-axes` | The `[:<qualifier>]` segment of a scope entry through the real mint path: which resources correlate one, for which op letters. |
| `resolved-scope` | `resolvedScope` on the token endpoints — the plaintext scope returned alongside the token, so a client never decodes a JWT — plus `scopeFilters` on search. |
| `token-assume` | `POST /v1/auth/token/assume`: re-minting your own token with one or more identity namespace values switched. |
| `principal-lookup` | Cross-context principal lookup — the same principal's profiles across every app context it reaches. |
| `namespaces` | Namespace placement (tenant-wide vs context-owned, fixed at registration) and namespace membership. |
| `issuers-token-exchange` | The trusted BYO-IdP issuer registry and RFC 8693 token exchange. |
| `invite-validation` | The validation rules around sub-user invitations: the frozen email while an invitation is outstanding, a profile role that must exist, activation only by accepting the invitation, and `acceptUrl` validated whenever it is supplied. |
| `status-validation` | `status` on the update paths — normalized and validated the same way as on the create paths. |
| `connection-failures.unit` | An offline check of how a long wait treats a lost connection (a few in a row are ridden out) and an error answer (it fails at once). It calls no API. |
| `ensure-namespaces.unit` | An offline check of the step that registers `org` and `client` before the first spec: a namespace the account has is left alone, and a refusal or an unreachable API is a warning, never a stopped run. It calls no API. |
| `scope-types.unit` | An offline check that a `data_scope` takes a list of values with `null` among them, and that the fields of a public record hold any JSON value. It calls no API. |

**Contexts, operations & the contract**

| Example | Demonstrates |
|---|---|
| `app-contexts` | App-context CRUD, the confirm-gated destroy cascade that drains a context's data, and minting a root-key token targeted at a non-default context via `contextId`. |
| `deleted-user-context-refusal` | A scoped key bound to a deleted user is not immediately revoked (authorization is cached), and is refused with `403` once that cache expires (slow); no new credential or access grant can be issued in an app context that is mid-teardown, while an already-existing access profile in it can still be updated. |
| `cross-context-isolation` | An object in one app context is invisible to a sibling context, on every read path. |
| `schema-lineage` | `basedOn` schema customization (a shared base + owner-specific variants), `specificityRank` namespace tie-breaks, and the `userId`/`scope` selectors on schema and document-lookup resolution. |
| `residency` | Inference region: requests are served from a US region by default, and one that asks for the global region is refused with a `403` unless the tenant is entitled to it. |
| `usage` | Usage counters after real operations. |
| `usage-reconcile` | Cross-tenant usage reconciliation: the totals across your live and test tenants agree. |
| `billing-exact` | Exact per-operation billing, pinned as before/after deltas rather than as directional assertions. Set `SMOKE_SHARED_TENANT=1` when other people use the tenant: the record cell then allows up to five attempts and passes only when one attempt reads the exact amounts. Needs API 1.1.0 or later. |
| `delete-fee-race` | Two concurrent deletes of the same user are billed once, not twice. It reads a tenant-wide counter, so run it when nothing else writes to the tenant. |
| `logs` | `GET /v1/admin/logs` — the API call log, its filters, and the delegation chain on delegate-minted traffic. |
| `erasure-requests` | `POST`/`GET /v1/erasure-requests`: submit, poll to completion, and check the certificate's own claims, including a partial `contextScope` that keeps the identity (`identityRetained`) and the `purge` rule for subject types, that a write an in-flight `purge` would undo is refused with `409 SUBJECT_ERASURE_IN_PROGRESS`, and that the deletion certificate's fingerprint recomputes from the response. Needs API 1.1.0 or later. |
| `data-export` | `POST`/`GET /v1/admin/export`: a context export polled to `completed`, its manifest and first volume downloaded through the returned links and checked (record count, volume size, each entry's SHA-256, a sensitive field masked), and a subject export of one person that holds their own and their shared rows and no one else's. Needs your root API key; slow, so `SMOKE_SKIP_SLOW=true` skips it. |
| `self-erasure` | `/v1/me/erasure`: the refusals that come before an end user's own deletion, including `SELF_ERASURE_NOT_ENABLED` for a context that has not turned the feature on. |
| `self-export` | `/v1/me/export`: the refusals that come before an end user's sign-in is checked, when they export their own data, including one for a root API key and one for a context that has not turned the feature on. |
| `negative-paths` / `error-contract` | The error contract — asserting error *bodies*, not just status codes. |
| `cors-preflight` | The browser preflight contract: the headers a browser-hosted SDK caller needs permitted in order to read an API error at all. |
| `vectros-version-header` | The `Vectros-Version` request header — sent explicitly, echoed back on a supported version, and rejected with `400` on an unrecognized one. |

## Credentials

Most examples run with your live API key (`VECTROS_API_KEY`) and the base URL.
The TypeScript examples write `org` and `client` scope values, so they register those two namespaces on your account before the first spec runs, when the account does not have them yet (tenant-wide, entity-backed). This needs your root API key; with any other key, register both yourself first (`POST /v1/namespaces`).
Two more drive specific examples (`VECTROS_TEST_API_KEY` is skipped cleanly when unset; the
behavior without `VECTROS_LIVE_TENANT_ID` is described below):

- `VECTROS_TEST_API_KEY` — your test-environment key (every account has one), for
  the tenant-isolation examples.
- `VECTROS_SMOKE_RUNS=1` — opts in to the `runs` example and the run part of `concurrent-writes`, which make real, billed agent runs (skipped otherwise). `VECTROS_RUN_SMOKE_API_KEY` — optional: the key `runs` and `concurrent-writes` use instead of `VECTROS_API_KEY`.
- `VECTROS_PUBLIC_SMOKE_API_KEY` — optional: the key the examples that need public access (marked above, and the public view part of `instant-field`) use, for an account that has public access turned on. Without it they use `VECTROS_RUN_SMOKE_API_KEY` when that is set, then `VECTROS_API_KEY`.
- `VECTROS_LIVE_TENANT_ID` — your tenant id. Needed by every example that mints a
  scoped key against a specific context: `cross-context-isolation`, `app-contexts`,
  `access-profiles`, `capabilities`, `token-assume`, `erasure-requests`, `invite-validation`,
  `identity`, `logs`, `deleted-user-context-refusal` and `data-export`. Three of those skip the tests that need it — `cross-context-isolation`, `app-contexts` and
  `token-assume`; **the other eight fail**, so set it before running the full suite.

Set `SMOKE_SKIP_SLOW=true` to skip the slow specs (multi-minute waits in `app-contexts`, `erasure-requests`, `issuers-token-exchange`, `trigger-firing`, `trigger-schedule`, `migrations`, `data-export`, the refusal half of `deleted-user-context-refusal`, and the opt-in erasure check of `public-view-projection`).

## Cleanup

Each example creates resources in setup and deletes them in teardown. Cleanup
failures are logged but never mask a real test failure.
