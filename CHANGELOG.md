# Changelog — Vectros examples

All notable changes to the Vectros examples are documented here. This project
adheres to [Semantic Versioning](https://semver.org). The version below is the
release version of this examples collection; each language example pins a
published Vectros SDK independently.

## 1.1.0 — 2026-12-30

### Added

- **`web-app/`: a small web app to start from.** People sign themselves up, everyone who signs in reads and searches the listings, and
  only a listing's owner edits it. It has no server and no API key. `npm run verify-sign-in` proves to Vectros that the Auth0 account is
  yours, with no token to copy. The README gives the setup commands one per line, because Windows PowerShell 5.1 does not accept `&&`.

New TypeScript examples and checks. Those marked *(1.1.0)* need a Vectros API 1.1.0 or later:

- **`records-set-if`** and **`records-delete-if`** *(1.1.0)*: one claim wins out of many made at the same time, and a record is
  deleted only while it still meets its condition. `records-set-if` also covers `records.check` in a script, and a condition marked
  `retryable`.
- **`documents-ocr`** *(1.1.0)*: text is read from a scanned PDF and from the scanned pages of a mixed PDF. Each page read is charged.
- **`trigger-schedule`** *(1.1.0)*: trigger rules with a `schedule`: what a schedule accepts and refuses, pausing and resuming, and a
  real scheduled run.
- **`public-token-required`** *(1.1.0)*: browser keys that require a signed token (`tokenMode: "required"`). Requests without a valid
  token are refused, and the token's filters narrow a read and a list.
- **`migrations`** *(1.1.0)*: a dry run and a real migration of a type's records.
- **`records-restore`** and **`records-masked-update`**: a change to a record is undone from its version history, and a sensitive
  value sent back as `[redacted]` on an update is kept.
- **`runs`** *(1.1.0)* also runs Python in the code sandbox, copies a list into it, and checks that two sandbox runs draw different
  random numbers.
- **`erasure-requests`** *(1.1.0)* asks for `retainedRows: "clearAttribution"` and checks that the shared record is kept and no longer
  names the erased user as an owner. It also checks what the erasure charged in its own app context, repeats a request under one
  `Idempotency-Key`, and checks that the script errors about an erased record are deleted.
- **`trigger-firing`** *(1.1.0)* starts a failed run again after its script is fixed, and reads the charge for the start.
- **`billing-exact`** *(1.1.0)* checks the charge for a record check in a script, also when the run fails.
- **`lookup-addition`** *(1.1.0)* checks what a dry run of a schema backfill costs.
- **`documents-upload`** and **`rag`** *(1.1.0)* check `indexCoverage`.

### Changed

- **The examples target SDK 1.1.0** (`^1.1.0`, `vectros>=1.1.0,<2.0.0`, Java `1.1.0`).
- **`models`** (TypeScript) expects `claude-sonnet-5-6` in the list of models.
- **`mcp-server`:** the examples expect the short index that `list_schemas` returns, and the full definition of one type with `recordType`.
  They need `@vectros-ai/mcp-server` 1.1.0 or later.
- The erasure smoke test no longer stops at the first lost connection of its long wait: up to five in a row are ridden out. An error
  answer still fails at once. `connection-failures.unit` checks this offline.
- **`billing-exact`:** its comments say why the credit breakdown does not add up exactly to `credits.used`.
- The CLI README says to sign in with `vectros login` first, and no longer links to a page that does not exist.

## 1.0.1 — 2026-12-26

### Changed

- **`mcp-server`:** the setup of the test data tries again when a create answers `409` right after a delete.
- **`mcp`:** the README says that `vectros bootstrap` stores the key in the CLI's keyring, so the CLI stays installed.
- **`lookup-addition`:** the README says that a schema backfill also fills a new lookup.

## 1.0.0 — 2026-12-24

### Added

- **`records-aggregate`** (TypeScript) counts the records of a type or a lookup match with `POST /v1/records/aggregate`, and continues a
  stopped call to the exact total.
- **`ScriptsSmokeTest`** (Java) and **`test_scripts`** (Python) read the newest version of a script and list its versions.
- **`self-export`** covers `/v1/me/export`, a person's export of their own data.
- **`data-export`** also covers `excludeFromPersonExport`, `includeTypes` and the text of a document created from text.
- **`public-search`** also covers `stemming`, `highlight` and the public searches counted in the usage report.
- **`capabilities`** also covers `mcp-connect`, the capability a member needs to sign in through a hosted MCP connector, and the access
  log's `actingViaKind` filter.
- **`mcp-server`:** an example of both MCP protocol revisions over HTTP, and of `stemming` in `hybrid_search`.
- **Java:** `AgentRunSmokeTest` starts an agent run and reads its events to the end (opt-in, `VECTROS_SMOKE_RUNS=1`), and
  `ChatSmokeTest` also asks a question about one document.
- **`runs`** (TypeScript) also reads a run's events through the SDK client.

### Changed

- **The examples target SDK 1.0.0** (`^1.0.0`, `vectros>=1.0.0,<2.0.0`, Java `1.0.0`).
- **`mcp-server`:** the examples need `@vectros-ai/mcp-server` 1.0.0 or later, and expect its 27 tools.
- **`mcp-server`:** the tests stop when `VECTROS_API_BASE_URL` is not set, and refuse `https://api.vectros.ai` unless
  `VECTROS_SMOKE_ALLOW_PRODUCTION=1` is set. `mcp/run.sh` sets the second one for you.
- The stream tolerance test expects what the Java SDK 1.0.0 does with an event it does not know and with a lost connection.
- The public-access examples name a public type's owners in the schema's `erasedWith`, and the trigger examples send a trigger rule's
  fields directly in the request.
- **`scripts-triggers`** reads the newest version of a script with `GET /v1/scripts/latest`.
- The app-context, deleted-user, document-ask and billing examples wait longer, or try again, before they fail. `SMOKE_SKIP_SLOW=true` also
  skips the deleted-user example.
- **The setup commands name the tenant** (`vectros bootstrap --tenant live`), which CLI 1.0.0 requires.
- The Java examples pass `limit` as an `int`, as the Java SDK 1.0.0 takes it.

## 0.23.0 — 2026-12-11

### Added

- **`public-instant-filters`:** exclusion filters on a public search: `filter.startsAt.ne` and `filter.startsAt.nin` keep every other
  record and the records that have no `startsAt` at all, with the same answer in `text`, `semantic` and `hybrid` search; an exclusion
  on an array field is refused.
- **`public-instant-filters`:** bounds that leave their own value out (`filter.startsAt.gt`, `filter.startsAt.lt`) and a range with
  `filter.startsAt.ne` on the same field, in every mode; a range on a `string` field (`filter.code.from`, `filter.code.lt`) in `text`
  search, compared by code point, and refused in `semantic` and `hybrid` search; exclusive bounds on a `number` (`seq`) and a `date`
  (`day`) field in every mode; a set of 25 values; the refusal of a sixth ranged field, of `.from` beside `.gt`, of an empty exclusive
  range, of more than 100 filter values and of a `q` of 33 words; and a `q` of 512 characters.
  The empty exclusive range on the `number` field has equal bounds (`filter.seq.gt=3`, `filter.seq.lt=3`): a `number` field holds
  fractions too, so `gt` 3 and `lt` 4 still leaves room for 3.5.
- **`erasure-requests`:** a completed request carries its deletion certificate (`kind`, `requestId`, `fingerprintAlgorithm`
  `SHA-256`), and the example recomputes its `fingerprint` from the response as sent: the SHA-256 of the certificate's canonical
  JSON (RFC 8785) without the `fingerprint` member.
- **`access-profiles`:** a role read reports `scopeSize`; a role of one small clause is far under every limit (`limitBytes` 5,632,
  `clauseLimit` 300, `overLimit` false).
- **`usage`:** version history has its own `history` section, on the account and on each environment, with `primaryStorageBytes`
  and `secondaryStorageBytes`; `records.auditStorageBytes` is gone; and the search index reports its vectors on
  `search.indexStorageBytes.vectors`. Each storage line is whole, non-negative bytes and credits.

### Changed

- **The examples target SDK 0.53.0** (`^0.53.0`, `vectros>=0.53.0,<0.54.0`, Java `0.53.0`).
- **`billing-exact`:** a record write is 21 milli-credits (20, plus 1 for its one index), and the reconciliation sums only the
  breakdown lines that are charges: `storageEstimateMilli` is an estimate, not part of `credits.usedMilli`, and is left out.
- **`app-contexts` and `erasure-requests`:** a deletion of freshly written data completes only once that data's audit history is
  confirmed erased, which takes about 16 minutes, so the context delete waits up to 22 minutes and an erasure up to 35. The three
  erasures in `erasure-requests` run at the same time, each with its own subject and contexts.
- **`records`:** the version-history example also shows that a field the schema marks `sensitive` never appears in history: after
  its value changes, the `UPDATE` entry shows `[redacted]` for it in `previousContent` and on both sides of the payload diff in
  `changedFields`, and neither value appears anywhere in the versions response.
- **`mcp`:** the examples require `@modelcontextprotocol/sdk` 1.32.0 or later (was `^1.0.0`). Earlier SDK releases carry
  security advisories that 1.32.0 fixes.
- **TypeScript README:** the spec table lists `upload-price`, `search-stemming` and `data-export`; `data-export` is listed among the
  examples that need `VECTROS_LIVE_TENANT_ID` and among the slow specs that `SMOKE_SKIP_SLOW=true` skips.
- **Rate-limit helper:** a wait paid for a 429 is reported to the operation that paid it, so examples that run at the same
  time each extend only their own deadline.

## 0.22.0 — 2026-12-06

### Added

- **`search-stemming`:** a keyword search also matches other forms of a word: an `AND` search for `invoice` finds a record that says
  `invoicing`, the same search with `stemming: false` does not (the exact word still does), and a `PHRASE` search matches the stemmed
  words in order.
- **`concurrent-writes`:** many writes of one account at the same moment are queued, not refused. Twenty concurrent synchronous
  script executions each commit (one refused for a rate or concurrency limit is retried after a short wait) and are all counted in
  `GET /v1/usage` within a minute. A burst of run starts beside chat calls on one prepaid balance starts as many runs as the
  account's concurrent-run cap and never more at once: the rest are refused only for the cap, none is refused `429 BALANCE_BUSY` or
  `503 BALANCE_UNAVAILABLE`, each run ends with exactly one terminal event, and every slot is returned. Both parts are billed. The
  run part starts real agent runs, needs `VECTROS_SMOKE_RUNS=1`, and measures a cap of 1 to 5 (above that, as on some plans, it
  warns and checks nothing).
- **`search-created-before-edit`:** `createdBefore` filters on when content was created, not when it was last indexed: a record created
  before the bound and edited more than a minute after it is still returned by a keyword search with that `createdBefore`.
- **`upload-price`:** each upload is charged when its file arrives: a text file (its text is read) the size price, 0.1 credit up to
  1,000,000 bytes and 0.02 for each further million bytes or part of one, counted in `documents.ingest.fileProcessed`; a PNG image the
  flat 0.1 credit, counted in `documents.ingest.fileStored`. Over 51,000,000 bytes, an upload that declares a document format, or no
  type and a file name whose extension does not give one, is refused `400` before any bytes are sent, and one that declares a type
  whose text is never read is accepted. It checks
  exact counter changes, so it runs alone.
- **`data-export`:** a context export of a throwaway context completes, and its artifact matches what the context holds: the manifest
  names the export and the context, says `complete: true` and counts exactly the records written; the first volume has the size the API
  and the manifest give, and every manifest entry in it has the SHA-256 the manifest gives; the records are the ones written, with the
  sensitive field written as `[redacted]`. A request for version history (`includeAuditHistory: true`) is refused `400`. This spec needs
  API 0.52.0 and a root API key; it is slow (an export takes minutes), so `SMOKE_SKIP_SLOW=true` skips the export part.

### Changed

- **The TypeScript examples register the `org` and `client` namespaces before the first spec runs**, when the account does
  not have them yet (tenant-wide, entity-backed): from API 0.52.0 a write that adds an `org` or `client` scope value is
  refused unless the namespace is registered, and signup does not register them. This needs a root API key. The step never stops a run: when it
  cannot register a namespace (another key, a rank already taken, no API reachable) it prints a warning, and the examples that
  write that namespace's values then fail with the API's `400`; register both yourself first (`POST /v1/namespaces`).
  `ensure-namespaces.unit` checks the step offline.
- **`search`:** a document hit's `sourceType` is `Document` (API 0.52.0 renamed it from `PartnerDocument`).
- **`erasure-requests`:** `auditDisposition: "purge"` is accepted for every subject type, so the spec asserts that a `purge` for an
  unknown user and for an unknown subject of another type is refused with `400` naming the subject, and creates no job. It also
  asserts that a `purge` for an org and for an entity of a namespace it registers is accepted and completes.
- **`records`:** the tombstone check asserts that the response holds only its six documented fields, rather than listing fields
  that must be absent.
  The typed array field specs also assert, in semantic search, a range over a `number` element and over a `date`
  element, and an element plus a range on a number list stored under a field name first used for text.
  Also asserts that a nested payload key named `class` is stored and returned like any other key. This check needs API 0.52.0.
- **`resolved-scope`:** `scopeFilters` may name one namespace more than once (any of its values), so the spec no longer expects a
  `400` for that; it asserts that a second repeated namespace and an entry named twice are refused.
- **The examples target SDK 0.52.0** (`^0.52.0`, `vectros>=0.52.0,<0.53.0`, Java `0.52.0`). The new and changed checks need API 0.52.0.
- **`mcp-server` query parity:** also asserts that `hybrid_search` takes `stopwords` `en` and `none`, and that any other value is
  refused before the API is called (needs `@vectros-ai/mcp-server` 0.23.0).
- **The examples that need public access turned on** (the `public-*` examples the README marks so, and the public view part of
  `instant-field`): act with `VECTROS_PUBLIC_SMOKE_API_KEY` when it is set, so they can run against an account that has public access turned on while the other examples keep their own key;
  without it they use `VECTROS_RUN_SMOKE_API_KEY`, then `VECTROS_API_KEY`, as before.
- **`public-search`:** also asserts the public search match options on the keyword index: `textMode=and` needs every word,
  `textMode=phrase` needs the words in order (with `slop`, that many positions apart at most), a common English word such as `and`
  is left out of an `and` match unless `stopwords=none`, and `textMode=complex` is refused `400`; on its text-only type it also asserts
  that `minSimilarity` and `minTextRelevance` are refused `400`. It also asserts the publish-time window: a one-millisecond window at a
  hit's own `publishedAt` returns it, one a millisecond later does not, and a reversed window is refused `400`.

## 0.21.0 — 2026-11-25

### Added

- **`array-item-limits`:** `validation.maxItems` on an `array` field: the spec asserts a write over the limit is a `400` naming the
  field and the limit, a write at the limit succeeds, and a record stored over the limit is still updated on another field.
- **`public-list-by-lookup`:** an anonymous list of a `projection` type by a lookup field it publishes (`GET /v1/public/records/{type}?<field>=<value>`):
  exactly the published records of that value, every page before the last full, never a private field or a record id, and a record leaves
  the list when it is unpublished; a private field is the same `404` as a type with no public records.
- **`public-search`:** range filters, `filter.<field>.from` and `filter.<field>.to` (inclusive, either alone) on a public `number`
  and a public `date` field: the spec asserts a hit inside the range and at each bound, no hit outside it, and `400 PUBLIC_SEARCH_FILTER_NOT_ALLOWED` for a
  bound that is not a plain decimal; and a set filter, `filter.seats.in`, that matches a value in the set and not otherwise.
- **`lookup-addition`:** adding a lookup to a type that already has a record: the spec asserts the earlier record is not found by
  the new lookup, a record written after it is, and the earlier record is found once it is updated.
- **`public-filter-only-search`:** a public search with a filter and no `q` lists the published records that match: the spec
  asserts it returns exactly the open records of one city (never a draft, never another city), the same records in the same order
  when paged one at a time, an `array` element match, and a `400` with no `q`, no `near.*` and no filter, or with `mode=hybrid`.
- **`public-instant-filters` and `public-search-sort`:** an anonymous search that filters an `instant` field by an exact moment, by a range (a day runs from its first millisecond to its last) and by a set, and that puts results in the order of a `number`, `date` or `instant` field, soonest first or last, records without a value last.
- **`public-media`:** an image document carries its public `url` from the upload, and where public images are not enabled an image
  upload is refused `503 PUBLIC_ACCESS_UNAVAILABLE`, which the image specs now assert.
- **`models`:** `cachePricing` on `GET /v1/models`: the read, five-minute-write and one-hour-write rates per 1K tokens in both regions,
  following the region premium.
- **`runs`:** a run of an older agent version whose budget is above the agent's period cap is refused `400 BUDGET_EXCEEDS_PERIOD_CAP`,
  naming the period, before anything is reserved or charged.
- **`scripts-execute`:** a script version that declares an `inputSchema` has it enforced on execute: an input that misses a required
  field or has the wrong type is a `400` naming the field.
- **`search-one-row-per-record`:** a record created and then written again at once (eight concurrent `PATCH`es; a `best_effort`
  upsert batch that creates it and updates it seven times) is one search result row: the spec counts rows with
  `uniqueDocuments: false` at 30 s and 120 s after the writes.
- **`capabilities`:** the `public-publish` and `script-egress-declare` names are accepted in `granted_capabilities` and read back.
- **`issuers-token-exchange`:** `acceptedIdTokenClientIds` on an issuer registration (stored and read back; more than ten entries, a
  blank entry and a duplicate are refused), and `additional_role_ids` on a self-signup entry (stored in order; too many, a repeat of
  `role_id` and an elevated role are refused).
- **`issuers-token-exchange`:** asking an operator to approve a pending issuer registration
  (`POST /v1/auth/issuers/{issuerId}/request-approval`): the request is recorded, a repeat keeps its request time, and a
  request without a note is refused.
- **`capabilities`:** the `public-keys` verbs (issue, list, revoke) in their own app context.
- **`public-search`:** an anonymous public search with a publishable key: a `projection` type offering `text` search (with
  `cacheSeconds: 0`) finds a published record by a word in a public field, the hit holds only the public fields, and a forged key is
  refused `403 PUBLIC_KEY_INVALID`. Needs public access on, a public budget, and public text search allowed by the account owner.
- **`search-field-order`:** ordering search results by a field: `sortBy` with a `number` or `date` field id and `order` (`asc` or
  `desc`). With no query, the type's records come in the field's order and an item without a value comes last in both directions;
  a `TEXT` query is ordered by a number field; paging follows the order; and a field order is refused `400` with a `HYBRID` query, a
  bad `order`, no `typeName`, `distance` with `desc`, and (for a key limited to one app context) a field that is not a sortable
  `number` or `date` field of the type.
- **`records`:** a search filter naming one value of an `array` field matches a record when any of its `string`, `number` or
  `boolean` elements equals it.
- **`instant-field`:** the `instant` field type: a value in any offset is stored and returned in UTC with milliseconds, an
  offset-less value is refused `400`, an equality lookup matches the same moment in any spelling, a range lookup orders by time,
  and a search range filter in ISO form compares `instant` and `date` fields by time. An `array` field with `itemType: instant`
  stores each element in UTC and a search filter matches a record when any element matches.

### Changed

- **The examples target SDK 0.51.0** (`^0.51.0`, `vectros>=0.51.0,<0.52.0`, Java `0.51.0`). The new and changed checks need API 0.51.0.
- **`public-media-asset`:** an `asset` field is accepted on any base schema (a private draft type, and a projection
  view that does not list it), and a sensitive one is still refused; an image still being processed has no download (`409
  NO_DOWNLOAD_FOR_MEDIA`); and, where images are processed, a private draft's image is downloaded from its private copy and the
  approval's listing write moves it to the published listing.
- **`public-view-geo-precision`:** the geo precondition now names the per-tenant setting: an owner of the account turns geo
  fields on by signing the Geocoding waiver in the developer portal.
- **`public-view-geo-precision`:** reads `VECTROS_RUN_SMOKE_API_KEY` first, like the other public-view specs, and creates its org with
  that same key.
- **`documents-upload`, `documents-reupload`, `documents-untyped-externalid`, `public-media-profile`:** every upload request sends
  `size`, except the checks of an upload without it.
- **`public-media-profile`, `documents-upload`:** an ordinary or untyped upload without `size` is refused `400 SIZE_REQUIRED`, and
  nothing is created.
- **`issuers-token-exchange`:** after an app context is deleted, the spec asserts that registering its issuerId with another key location is refused with `400 ISSUER_ID_RETIRED`, and that the refusal names none of the old values. It also asserts that the same provider can register the issuerId again.

## 0.20.0 — 2026-11-14

### Added

- **`public-view-geo-precision.spec.ts`** (opt-in, `GEO_SEARCH_CHECK=1`): a projection public view with a `geo` field under
  `"exact"` and under a 1000 m grid, read through `GET /v1/records/{id}/public-view`, and the `PUBLIC_VIEW_GEO_PRECISION_REQUIRED`
  and `_INVALID` refusals. Needs public access turned on and geo fields enabled for the account the API key belongs to.
- **`public-media-profile`:** a document type with `fileProfile: PUBLIC_MEDIA` and the refusals the profile adds, among them an
  upload without `size` (`SIZE_REQUIRED`); with `size`, the storage service refuses a PUT with another `Content-Type` or length.
- **`public-media-asset`:** the `asset` and `assets` field types and their refusals (`ASSET_FIELD_NOT_ALLOWED`,
  `ASSET_NOT_ATTACHABLE`). The image publish-state check is skipped unless `PUBLIC_MEDIA_PROCESSING=1`, since
  no image completes processing in this version.
- **`public-view-projection`:** a record type whose `publicView` lists some of its fields; `GET /v1/records/{id}/public-view`
  returns only those, archiving the record unpublishes it, and a `pv_` type name is refused. This spec and `public-media-asset`
  need the account's public access turned on by the account owner; without it they fail saying so.
- **`self-erasure`:** the refusals that come before an end user's own deletion (`/v1/me/erasure`): a root key
  (`SELF_ERASURE_SCOPED_TOKEN_REQUIRED`), a context that has not turned the feature on (`SELF_ERASURE_NOT_ENABLED`), no identity
  provider (`SELF_ERASURE_NO_ACTIVE_ISSUER`), a grace period over 30 days, and an unknown request id.
- **`documents-hostile-file`:** a DOCX zip bomb uploaded beside the sample files ends `SKIPPED` with
  `extraction.outcome: UNREADABLE`, and the other files are indexed.

### Changed

- **The examples target SDK 0.50.0** (`^0.50.0`, `vectros>=0.50.0,<0.51.0`, Java `0.50.0`). The new and changed checks need API
  0.50.0.
- **The upload specs send `size` and every header in `requiredHeaders`.**
- **`runs`** (opt-in, `VECTROS_SMOKE_RUNS=1`) also covers a stored script offered as a tool, the `rag_ask` tool within
  `budget.ragMaxInferenceCents` (the key also needs `inference:r`, `search:r` and `documents:c`, `documents:r` and `documents:d`), a
  per-agent daily cap (`402 AGENT_BUDGET_EXHAUSTED`), and `GET /v1/runs`.
- **`scripts-execute`:** declaring an operation in `optInOperations` needs the capability mapped to it.
- **`schema-reserved-fields`:** a filterable field whose id starts with `_geo_`, or is `publicCopy` or `public_copy_owner`, is
  refused.
- **`documents-upload`:** a `fileType` that is not a media type (`pdf`) is refused with `400`, and a small image ends `SKIPPED` with
  `extraction.outcome: NOT_EXTRACTED`.
- **`usage`:** checks the credit fields `admissionLimit`, `includedCredits` and `overage`.
- **`issuers-token-exchange`:** in Python and Java, listing access profiles retries for up to 20 seconds until the new profiles
  appear, since the list is eventually consistent; in TypeScript and Java, the one-active-issuer-per-context check registers in a
  context of its own.
- **`public-view-projection`:** every call uses the same API key, so the org and its records are in the same tenant; the owner
  erasure check is opt-in (`PUBLIC_VIEW_ERASURE_CHECK=1`) and reports the erasure request's state when it does not complete.

## 0.19.0 — 2026-11-07

### Added

- **A stored-agent lifecycle spec, `agents`:** create with the documented defaults, a repeated create returns the existing agent,
  `?upsert=true` writes a new version only when the definition differs, a stale `expectedVersion` is `409`, earlier versions with
  `?version=N`, the refusals (`400`), and retire, restore and purge.
- **A run spec, `runs`:** a read-only tool call and a settled charge within a 25-cent cap, `GET /v1/runs/{id}` agreeing on the charge, an
  idempotency replay, and cancelling an ended run. It makes a real, billed run, so it is skipped unless you set `VECTROS_SMOKE_RUNS=1`,
  and it needs agent runs switched on for the tenant by an account owner.
- **An MCP agent-run spec, `23-agent-run`:** `agent_list`, `agent_run` and `run_get` end to end, with one real, billed run; opt-in the same
  way. The MCP handshake spec expects the three new tools.
- **Stream-tolerance checks in the TypeScript, Python and Java SDK suites,** which replay shared raw event streams (an unknown event or
  field, keepalive comments, a malformed frame, a cut connection, split frames) through each SDK's decoder with no API calls
  (placeholder credentials are enough). The streams ship with the TypeScript example; the Python and Java checks skip without them.

### Changed

- **The examples target SDK 0.49.0** (`^0.49.0`, `vectros>=0.49.0,<0.50.0`, Java `0.49.0`). The MCP handshake, agents and re-upload
  checks need `@vectros-ai/mcp-server` 0.19.0 or later.
- **The file-upload checks cover a file with no extractable text** (a small image ends `SKIPPED` with `extraction.outcome: NO_TEXT` and a
  `404` on its text) **and a long file** (150,000 characters extracted whole). The text-document checks read a text in parts with
  `limit` and `offset` and filter the document list by `type`.
- **The chat, RAG, residency and usage checks read the milli-cent fields** (`inferenceBalanceCentsChargedMilli`, `balanceCentsMilli`) and
  pass only against API 0.49.0 or later.

### Fixed

- **The MCP re-upload check expects the server's note to list every state indexing can end in** (`INDEXED`, `SKIPPED`, `STORED`, `FAILED`).
- **The smoke suite no longer leaves folders behind on a shared tenant.**

## 0.18.5 — 2026-10-25

### Changed

- **The examples target SDK 0.48.0.** The TypeScript example's `@vectros-ai/sdk` range is `^0.48.0`, the Python
  requirement is `vectros>=0.48.0,<0.49.0`, and the Java example builds against `0.48.0`.
- **The two-DELETE billing check is its own spec, `delete-fee-race`.** It checks that two concurrent
  `DELETE /v1/users/{id}` calls bill once, not twice: the user is gone exactly once, and the race costs less than twice one
  delete. It reads the tenant-wide credit counter before and after, so run it when nothing else writes to the tenant.
- **The script-execution billing check allows a difference of five milli-credits** between a script that does billable work and
  one that does none.
- **The Python smoke client sets explicit timeouts.** Every request from the Python smoke suite has a 60-second read timeout
  (it bounds each wait for the server, not the whole request), and requests made through the SDK wait at most 10 seconds to
  connect, so an unreachable host fails quickly.
- **The comments in the shipped specs describe what each check does.**

### Documentation

- **The Python and Java READMEs list the checks that make no API calls** (`test_sse_comment_frames`,
  `test_client_timeouts`, `SseCommentFramesTest`).
- **The TypeScript README documents `SMOKE_SKIP_SLOW=true`, which skips the slow specs.**

## 0.18.4 — 2026-10-12

### Changed

- **The examples target SDK 0.47.0.** The TypeScript example's `@vectros-ai/sdk` range is `^0.47.0`, the Python
  requirement is `vectros>=0.47.0,<0.48.0`, and the Java example builds against `0.47.0`.
- **The checks that call the default model leave room for its reasoning.** The default model is `claude-haiku-5-5`, which
  can reason before it answers, and the reasoning counts against `maxTokens`. The TypeScript chat, document-question and retrieval-grounded-answer checks, and the Python and Java chat and retrieval-grounded-answer checks, ask for a `maxTokens` of 512 where they assert on the text of a reply.
- **The model-catalog check expects the newer Claude models.** It expects `claude-haiku-5-5` and `claude-sonnet-5-5`, the
  1,000,000-token context windows of the newer Claude models, their per-token rates and the prompt-length rate card of
  `claude-haiku-5-5`, so it fails against a deployment that does not serve them. It asserts that the default model is a
  catalog model available on the free plan instead of naming one.
- **The namespaces example's comment no longer says `org` and `client` are provisioned at signup.** Every account
  registers them explicitly, like any other namespace; the assertions are the same.
- **The Python example's test runner is `pytest` 9.0.3** (it was 8.3.4, which carries a published advisory). The tests and
  assertions are unchanged.
- **The Python example's README states Python 3.10 or later,** which the pinned `pytest` requires (the `vectros` SDK itself
  supports Python 3.8 and later). The command-line example's README says `vectros bootstrap` uses your `vectros login`
  session and asks you to paste a portal token only when there is none.
- **Source comments state their rules themselves.** Comments that pointed at internal documents now say what the
  rule is. No behavior changes.

### Added

- **The Python and Java examples check that a stream carrying comment lines reads the same.** Comment lines (lines starting
  with a colon) may appear in a streamed chat, retrieval-grounded or document answer, and compliant readers ignore them. The
  checks serve a canned stream with comment lines before the first event, between events and right before `done`, and
  assert that the SDK yields the same events as the same stream without them. A hand-written stream parser must ignore
  comment lines the same way. The checks need no credentials and no network.
- **A deleted user stays deleted when concurrent updates raced the delete.** The user-update examples gain a check that once a
  `DELETE /v1/users/{id}` has answered `204`, the user is gone (`404`) however concurrent `PUT /v1/users/{id}` calls
  interleaved with it, and that a losing update answers `404` or a retryable `409`. The existing race check is unchanged.

## 0.18.3 — 2026-10-01

### Added

- **A request that names a provider alias the tenant has not configured is refused.** The inference examples send an
  unknown `providerAlias` on chat, RAG and document ask and check each is a `403` that names the alias, with a
  control that the same chat call without an alias is served normally.
- **An `externalId` needs a `schemaId`, or an explicit confirmation.** A new example pins all three outcomes: an
  `externalId` with no `schemaId` is a `400` naming both ways out; the same request with `confirmUntyped` is
  created; with a `schemaId` it is created. The file-upload route's refusal is pinned too.
- **RAG `search.limit` is bounded to 1-100.** The RAG example checks that 101 and 0 are each a `400` that states the
  range, and that 100 is accepted and the results event carries `hasMore`.
- **`acceptUrl` on an invitation is validated even when no email is sent.** The invite example checks that a
  non-https scheme, a plain-http URL and an IP-literal host are each a `400`, and that a valid https URL is accepted.
  A `javascript:` value is refused by the platform's edge before it reaches that validation, which the example pins
  separately.
- **The erasure example covers a partial `contextScope` and the `purge` rule.** An erasure request that lists one
  context erases that context and keeps the subject's account-wide identity: the certificate reports
  `identityRetained` and the subject still resolves. The subject's access profile in the listed context is gone and one in an unlisted context
  survives. `auditDisposition: purge` is a `400` for a subject type whose audit history cannot be purged, with a
  control showing a supported type gets past that check.

### Changed

- **The examples target SDK 0.46.0.** The TypeScript example's `@vectros-ai/sdk` range is `^0.46.0`, the Python
  requirement is `vectros>=0.46.0,<0.47.0`, and the Java example builds against `0.46.0`.
- **The examples that patch a document use the flat request** (`patchDocument({ id, title })`), which the
  TypeScript SDK 0.46.0 and later require. The `{ id, body: { … } }` shape does not compile against it.
- **The TypeScript and MCP examples that create an untyped document with an `externalId` pass `confirmUntyped: true`.**
  The re-upload, search and usage-metering examples and the MCP document-ingest examples create such documents. The
  MCP examples also show the refusal an agent sees without it.
- **The MCP file re-upload example checks the replacement signal.** After a file is replaced under an existing document,
  the ingest response reports `created:false` and points to the document's `fileItemId`, not `indexStatus`, as the
  signal that the new file has been adopted.
- **The `residency` example describes inference region.** Requests are served from a US region by default, and a
  request for the global region from a tenant without the entitlement is refused with a `403`. Its suite name and
  description say "inference region" and make no claim about where stored data lives.
- **The model catalog example matches the current lineup.** It expects the current aliases, including the Amazon and
  Meta models, and checks that the retired ones are absent. Output pricing is checked as exactly 5:1 for Anthropic
  models and as at least the input price for the others.
- **The scope-qualifier example treats `documents` like `records` and `entities`.** A `documents` entry takes a
  qualifier (a document type) on every operation, so `documents:r:<type>` mints; `users` takes one on the
  sensitive-reveal operation only, which the example checks is refused elsewhere.
- **The exact-billing example can run against a tenant other people are using.** By default the record cell makes one
  attempt, and the create and the delete must each read exactly 6 milli-credits. With `SMOKE_SHARED_TENANT=1` it
  allows up to five attempts and passes only when a single attempt reads exactly 6 for both, printing every attempt
  on failure.
- **The namespaces example removes the contexts it creates even when its setup fails.**

## 0.18.2 — 2026-09-22

### Added

- **The TypeScript examples now pin the exact refusal each of four documented limits produces, not just
  that some refusal happens.** A batch write over 50 items is a `400` naming the limit, the atomicity mode
  and the count you sent; an `all_or_nothing` batch too large to commit atomically is processed and
  every item reports `not_committed` with the batch-level reason `batch_refused`, and nothing is
  written; a script result over the size cap (256 KB, or 16 KB when the call carries an
  `Idempotency-Key`) is a `400` with `errorCode: RESULT_TOO_LARGE` and the `limit` that applied; a
  script transaction over 100 storage rows is a `400` with `errorCode: WRITE_BUFFER_CAP_EXCEEDED` and
  both the `total` and the `limit`. Each has a positive control within its limit that succeeds.
- **Two behaviours that had no example.** An app context's `readAccessLogDefault` (Vectros 0.44.0 and later) is set with an update,
  read back, left alone by an update that omits it, and turned off with an explicit `false` (a new
  context reports `null`). And a trigger rule whose script writes a record of the type it fires on is
  bounded: the chain recurses a few times and stops, and the platform records no failure for the hop
  it severs. The trigger example waits out a deliberate quiet window, so it adds roughly a minute and a half to a
  full run (up to several minutes if the platform is slow; set `SMOKE_SKIP_SLOW=true` to skip it).

### Changed

- **The issuer examples now reflect that a trusted issuer registered without a verified company domain
  starts as *pending verification*** (Vectros 0.45.0 and later). Such an issuer accepts no token exchange
  until its registrant proves control of the identity provider, so the examples now check the pending
  status and its challenge fields, that a token exchange against it is refused like an unregistered
  issuer, that its status can't be changed by an update, and that verification with an unverifiable token
  or a `jwksUri` that differs from the one the issuer publishes is refused. Checks that need an
  already-active issuer (a suspended issuer's exchange, a signature failure against a registered issuer)
  are no longer part of these examples, because an active issuer can't be created without a real identity
  provider that completes verification.
- **Repinned the SDK floor each language example declares to 0.45.0** (TypeScript `^0.45.0`, Python
  `>=0.45.0,<0.46.0`, Java's assembled `pom.xml` default `0.45.0`) — the wave this release's issuer-
  verification examples above were written against.

### Fixed

- **The TypeScript examples' README was missing the `deleted-user-context-refusal` example from its
  spec table.** Documented it, and corrected the `VECTROS_LIVE_TENANT_ID` requirement list it belongs
  in.
- **The namespace-registration examples (all three languages) could fail on a repeat run** with a
  "specificityRank already in use" error, because one example registered its namespace at a fixed
  rank instead of a fresh one each run. Runs are now independent of each other.

## 0.18.1 — 2026-09-17

### Added

- **The TypeScript examples now demonstrate more of the Vectros API's behavior, not just its
  happy path.** New coverage: script version listing (the `sourceOmitted`/`includeSource` split
  and the `latest`-version lookup), a trigger rule's capability-gated grants (a control-plane
  scope or a different principal both need an explicit capability), a deleted record's tombstone
  (its narrowed response shape and its own scope requirements), why a credential bound to a
  deleted user or a tearing-down app context stops working, invite acceptance being required
  before an invited account can go active, idempotent delete handling, referential guards on
  deleting a script or schema still in use, hardened issuer registration (rejecting an insecure
  `http://` endpoint, locking a claim-defining field once real users are bound, restricting a
  registration to a verified company domain), single-use presigned upload URLs, forced-download
  responses, the accounting-of-disclosures `subjects` shape, and filtering the admin log by
  resource. No existing example's documented behavior changed.

### Fixed

- **The TypeScript document-upload examples send the header a presigned upload URL requires.**
  An API that makes presigned upload URLs single-use bakes a conditional-write header into the
  URL's signature and names it in the upload response (`requiredHeaderName` /
  `requiredHeaderValue`); a PUT without it is rejected by storage with a 403. The upload,
  re-upload and `storeText` examples now read that header from the response and send it, and send
  no extra header when the response names none, so they work against API versions on either side
  of the change. The shared `presignedUploadHeaders` helper does the reading.

- **The Java and Python rate-limit-visibility comments name the mechanism and refer to
  sibling examples by name.** No behavioral change.

### Changed

- **The API-logs example checks a failed call's `errorCode` by its shape, not against a fixed
  list.** It used to require every `errorCode` to be one of a hand-kept list of failure reasons,
  and failed whenever the platform added a new one. It now checks what the API promises: an
  upper-case token, with at least one present on a run that deliberately provokes a coded failure.

- **Dependency maintenance** — repinned the TypeScript, Python, and Java examples to `0.44.0`.

## 0.18.0 — 2026-09-07

### Added

- **The TypeScript examples cover the 0.43.0 surface**, roughly doubling what they
  demonstrate about writing several things at once:

  - **Batch record writes** — both commit modes of `POST /v1/records/batch` and the
    difference between them, the per-item result list (which is what you inspect,
    since the response is HTTP 200 even when every item failed), and the two item
    outcomes that only exist in this release: `forbidden`, meaning the fix is to
    your credential rather than to the item, and `not_committed`, meaning the item
    was fine and a different one aborted the batch. Also shown: an item may depend
    on a row an earlier item wrote in the same `all_or_nothing` batch.
  - **Running a stored script** — `POST /v1/scripts/execute`, including what a
    script sees of its own uncommitted writes: a list subtracts what it deleted and
    shows what it updated, a second write to one row builds on the first, and a
    uniqueness guard sees a row staged moments earlier. Plus the `Idempotency-Key`
    replay.
  - **Storing scripts and declaring trigger rules** — version immutability, the
    schema opt-in a rule requires, the manifest vocabulary, and the couplings that
    stop a schema being deleted or reconfigured out from under a live rule.
  - **The scope qualifier grammar** — which resources take a `:<qualifier>` on which
    operations, including the new `scripts:x:<name>`, and why an entry whose
    qualifier would be ignored is refused when you mint it rather than accepted and
    quietly disregarded.
  - **Schema field ids the platform reserves** in the search index, and the ways
    that check deliberately does not over-reach.
  - **Browser preflight** — the headers a browser-hosted SDK caller needs permitted
    in order to read an API error at all.
  - **`resolvedScope` and `scopeFilters`**, **`status` validation on the update
    paths**, and **`externalId` collisions** on document re-type and entity update.

### Changed

- **Every language example now targets Vectros SDK 0.43.0** (`^0.43.0` for TypeScript,
  `>=0.43.0,<0.44.0` for Python, `0.43.0` for Java). One thing to know before you
  upgrade a project built from these examples: 0.43.0 removes `PENDING` from the
  accepted values of the `status` field on a user *request*, which narrows a
  generated enum. Code that names the `PENDING` member of the request type will no
  longer compile — switch to the response type's enum, or to the string literal.
  Nothing in these examples used it.

## 0.17.0 — 2026-08-30

### Added

- **Python and Java gain new coverage for access profiles, in-request capability
  behavior, activity-log queries, and namespace registration** — four areas the
  TypeScript example already demonstrated (in whole or in part) but Python and
  Java did not, now brought to closer parity across all three languages: access
  profile / role CRUD and composition, every named `granted_capabilities`
  behavior (`member-lifecycle`, `forensic-read`, `context-directory-read`,
  `delegate-mint`, `delegate-principal-stamp`), the activity-log query surface,
  and namespace placement (tenant-wide vs. context-owned) plus membership
  resolution.
- **Substantially deepened existing TypeScript coverage** across access
  profiles, capability behavior, erasure requests, user identity resolution
  (including cross-context collision handling), namespace placement, schema
  lineage (`basedOn` customization + `specificityRank`), `POST
  /v1/auth/token/assume`, usage/credits reporting, and invite validation — more
  scenarios per surface, not new surfaces, on top of what was already
  demonstrated there.

### Changed

- Examples repinned to **Vectros SDK 0.42.0**. The TypeScript examples pin
  `@vectros-ai/sdk@^0.42.0` (was `^0.41.0`); the Python range moves to
  `vectros>=0.42.0,<0.43.0`; the Java example now pins `ai.vectros:vectros-sdk:0.42.0`.

## 0.16.0 — 2026-08-27

### Fixed

- The TypeScript example's list-CRUD app-context test now drains every page via `nextCursor` instead
  of trusting the default single page, so a freshly-created context is asserted reliably regardless
  of how many prior contexts the tenant has accumulated.

## 0.15.0 — 2026-08-19

### Added

- Live coverage for the `mcp` example's `lookup_principal.contextId` parameter (API 0.40.0
  namespace placement) in both resolve mode and lookup mode, plus a namespace-registration fixture
  the lookup-mode entity tests now require.

### Changed

- Examples repinned to **Vectros SDK 0.40.0**. The TypeScript examples pin
  `@vectros-ai/sdk@^0.40.0` (was `^0.39.0`); the Python range moves to
  `vectros>=0.40.0,<0.41.0`; the Java example now pins `ai.vectros:vectros-sdk:0.40.0`.

### Fixed

- The `mcp` example's fixture setup test no longer lets one missing scope silently skip an unrelated
  fixture (schema/document/namespace provisioning are independent preconditions, gated by different
  scopes); each is now attempted and reported independently.
- A `contextId` test in the `mcp` example now checks its namespace precondition directly and skips
  honestly instead of failing with a misleading assertion message when the precondition isn't met.

## 0.14.0 — 2026-08-12

Examples repinned to **Vectros SDK 0.39.0**. The TypeScript examples pin
`@vectros-ai/sdk@^0.39.0` (was `^0.38.0`); the Python range moves to
`vectros>=0.39.0,<0.40.0`; the Java example now pins `ai.vectros:vectros-sdk:0.39.0`.

### Added

- **`AuthSmokeTest` (Java), `test_auth.py` (Python), and the TypeScript identity
  example now cover 0.39.0's scoped-token TTL cap and credential-id semantics** —
  minting a token with `expiresInSeconds` above 3600 (1 hour) is rejected, and
  a token's reported `principalKeyId` is unique per mint (it's the token's own
  JWT id, not the identity it's bound to).

- **New coverage across all three languages for the trusted BYO-IdP issuer
  registry and RFC 8693 token exchange** — the full issuer-registry CRUD
  contract, every request-validation and routing rejection `exchange()` can
  produce, and a real 401 against a genuine public JWKS with an unverifiable
  signature.

- **New coverage for user-invitation validation** (email frozen while an
  invite is outstanding; an access-profile `roleId` must name an existing
  role), **composite-lookup declare-time refusals** (the schema-authoring
  rules a composite lookup must satisfy), and **`exists-by-email` +
  `AccessProfileResponse.email`**.

## 0.13.0 — 2026-08-05

Examples updated for **Vectros SDK 0.38.0**. The TypeScript examples pin
`@vectros-ai/sdk@^0.38.0` (was `^0.37.0`); the Python range moves to
`vectros>=0.38.0,<0.39.0`; the Java example now pins `ai.vectros:vectros-sdk:0.38.0`.
This release adds coverage for composite lookups — 0.38.0's headline feature — the
new `data_scope` placement matchers, the `sortFrom`/`sortTo` lookup window, and the
`Vectros-Version` request header, plus a search-consistency example for record
updates.

### Fixed

- **The Java quickstart's published Maven coordinate had drifted from the SDK its
  own source was tested against.** The public coordinate stayed pinned at
  `ai.vectros:vectros-sdk:0.29.9` while the example's source was written against
  `0.33.0` and then `0.34.0`, from `examples-v0.7.0` through `v0.12.0`. The
  coordinate now tracks the SDK the example is written and verified against.

### Added

- **Composite lookups (`composite-lookup`, TypeScript; `CompositeLookupSmokeTest`,
  Java)** — a schema declares a lookup over two fields at once (`fieldNames` in
  place of `fieldName`), queried with `field=status,area` plus the new `values`
  parameter. Covers a fully-specified match, a partial tuple (fewer values than
  declared, grouped by the field(s) left unspecified), the POST body form, the
  `sortFrom`/`sortTo` sort-key window on a fully-specified tuple, and the
  array-typed `values` parameter's wire encoding — verified with a value that
  itself contains a comma.
- **`data_scope` placement matchers (`auth`)** — two new cases mint a scoped token
  using `${{ under.self.scope.<namespace> }}` (work with entities one level under
  your own without enumerating them) and the `"*"` dimension wildcard (one clause
  covering every ownership dimension at once).
- **`Vectros-Version` request header (`vectros-version-header`)** — a new example
  sends the header explicitly (the SDKs don't send it themselves yet), confirms it
  is echoed back on a supported version, and that an unrecognized version is
  rejected with `400 UNSUPPORTED_WIRE_VERSION`.
- **`records-update-consistency`** — an update makes the new content searchable
  and the old content stops surfacing, with no window where search shows stale or
  missing content.

## 0.12.0 — 2026-07-26

Examples updated for **Vectros SDK 0.37.0**. The TypeScript examples pin
`@vectros-ai/sdk@^0.37.0` (was `^0.36.0`); Python, Java, and CLI pin their SDKs
independently. This release adds coverage for `basedOn` schema customization
and its supporting fields, and rounds out the search response fields 0.37.0
completes.

### Added

- **`basedOn` schema customization (`schema-lineage`)** — a new example shows the full
  lifecycle: the first schema under a type name has no `basedOn` and becomes that name's
  shared base; a second schema of the same name is rejected unless it declares `basedOn`
  against the base; a schema that does declare it becomes a customization owned by a user
  or a scope. `GET /v1/schemas?recordType=` and creating a record by type name alone both
  resolve to the caller's own customization when one exists, otherwise the shared base.
- **`specificityRank` on scope namespaces (`schema-lineage`)** — a new case registers a
  custom namespace with an explicit `specificityRank` (required on every custom namespace
  now) and shows the tie-break it exists for: when a caller holds two scope dimensions at
  once, the higher-ranked one's customization wins.
- **`userId`/`scope` selectors on document lookup (`schema-lineage`)** — a new case shows a
  root API key resolving a lookup field as a specific user would, reaching a customization
  that declares a field the shared base doesn't.
- **Context-targeted token minting (`cross-context-isolation`, `app-contexts`)** — the
  cross-context examples now show how a root API key seeds the first schema of a type in a
  context other than its own: mint a token targeting that context with no bound user, then
  create the schema with it.
- **`externalId` and `hasMore` on search hits (`search`)** — new cases show a search result
  carrying the matched item's `externalId`, and the explicit `hasMore` flag that tells you
  whether another page of results is available.

### Changed

- **Search `limit` now reaches its full 1–100 range (`search`)** — a new case with more
  than 50 matching records confirms a `limit` above 50 now returns them all, instead of
  silently capping at 50.
- **TEXT-mode search hits carry a real `textScore` (`search`)** — a new assertion confirms
  keyword-mode results are ranked (`textScore > 0`), not the placeholder `0` every hit
  previously carried.

## 0.11.0 — 2026-07-22

Examples updated for **Vectros SDK 0.36.0**. The TypeScript examples pin
`@vectros-ai/sdk@^0.36.0` (was `^0.35.0`); Python, Java, and CLI pin their SDKs
independently. This release adapts the examples to the behavior 0.36.0 changed
and adds coverage for its new fields.

### Added

- **Large whole numbers as strings (`type-fidelity`)** — a new case shows that a value
  near 2^63 is stored byte-exact when sent to a `string` field. This is the pattern to
  use now that every number must fall within the signed 64-bit range: an out-of-range
  value in a `number` field is refused with a `400`, and a large whole number kept as a
  string stores exactly and supports exact-match lookup.
- **Activity-log `requestId` and `errorCode` (`logs`)** — the log-viewer example now reads
  the per-call `requestId` (the id to quote to support, the same one returned in an error
  body) and, on a failure rejected with a typed reason, branches on `errorCode` rather than
  matching the message text.
- **Identity surface in the log `resource` filter (`logs`)** — a new case seeds an
  identity-entity create and filters `GET /v1/admin/logs` by `resource: 'entities'` — the
  identity surface, now documented alongside `namespaces`. The legacy `orgs`/`clients`
  filters remain accepted for rows written before those surfaces were folded into `entities`.
- **Scoped-token idempotent create-or-get (`identity`)** — two new cases mint a real scoped
  token instead of using the root key: one shows a `users:c`+`users:r` token completing an
  idempotent create-retry, the other shows a `users:c`-only token correctly receiving an
  "already in use" error rather than the existing user's data, since being handed back an
  existing item on a collision is a read of that item and needs the paired read scope.

### Changed

- **Access-profile identity overrides reference real entities (`access-profiles`)** — override
  values are now authorized like scopes. The example seeds real `org`/`client` entities and
  overrides to their ids; a companion case shows that an override to a nonexistent entity is
  refused with a `400`.
- **Structured index failures (`indexFailure`)** — the record/document index-poll helpers now
  surface `indexFailure.code` (a stable, branchable reason such as `VECTOR_LIMIT_EXCEEDED` or
  `EMBEDDING_FAILED`) instead of a bare "failed" message when indexing fails.

## 0.10.1 — 2026-07-20

### Fixed

- **TypeScript examples README** — the `identity` row described the example as covering
  "Clients, organizations, and users". The example itself moved to the namespaced
  identity-entity surface in 0.10.0; the description had not. It now reads "Users and
  namespaced identity entities (`org`/`client`); parent ownership via `scopes`", matching
  what the example demonstrates.

## 0.10.0 — 2026-07-18

### Added

- **Type fidelity (`type-fidelity`)** — a new example proving that a schema's declared field types
  survive the full round-trip across records, identity entities, and documents: a `number` reads back
  as a number (not `"30"`) and a `boolean` as a boolean on the create response, a GET, and a list page;
  a resource stays updatable after create (a partial update never fails validation against an untouched
  typed field, and that field keeps its type); an identical no-op upsert cuts no new version; and a
  large payload field is preserved intact across a partial update.

### Changed

- **Identity examples migrated to the generic entities API** — the identity examples now use the
  namespaced `POST /v1/entities/{namespace}` surface. The previous `/v1/orgs` and `/v1/clients`
  routes and their `orgId`/`clientId` fields are retired: `org` and `client` are now two built-in
  namespaces of a single generic entity type. `identity` creates, reads, updates, lists, and deletes
  entities via `createEntity`/`getEntity`/`updateEntity`/`listEntities`/`deleteEntity` (with
  `namespace: 'org'` or `'client'`), expresses a client's parent org as a `scopes: ['org:<id>']`
  edge, and lists an org's clients with `?scope=org:<id>`.
- **Ownership is authored through `scopes` everywhere** — the record, document, and folder examples
  (`records`, `records-archive`, `documents-text`, `documents-upload`, `folders`) now set ownership
  with a `scopes: ['org:<id>']` array instead of the retired `orgId` field, and read it back from the
  response `scopes` list. Owner-narrowed listing and search use `?scope=namespace:value`, and a
  scoped token's data scope is keyed by `scope:<namespace>` — for example
  `dataScope: { 'scope:org': ['<id>'] }`.
- **Access-profile identity overrides (`access-profiles`)** — `identityOverrides` are now keyed by
  `scope:<namespace>` (`scope:org`, `scope:client`, or any namespace you register) rather than the
  retired `orgId`/`clientId` keys.
- **TypeScript examples SDK pin** — bumped `@vectros-ai/sdk` from `^0.34.0` to `^0.35.0` to track the
  release that introduces the generic identity-entity surface. This is a breaking API change: the
  older identity routes and fields are no longer available.

## 0.9.0 — 2026-07-12

### Added

- **Record archive lifecycle (`records-archive`)** — a new example walking a record through
  `ACTIVE → ARCHIVED → ACTIVE`: it creates a searchable record, archives it and confirms search
  no longer returns it, then reactivates it and confirms it is searchable again — while proving the
  record stays retrievable by id and listed by `GET /v1/records` the whole time (archive retracts
  from search only, never from storage).
- **Payload tiering + safe full-replacement (`records-tiering-safety`)** — shows how a large record
  payload is stored externally so a list/lookup returns only the indexed projection (flagged with
  `payloadPartial`), and how a `PUT` rebuilt from that projection is rejected rather than silently
  clearing the omitted fields. Demonstrates the three safe paths: `PATCH` to preserve omitted fields,
  `?includePayload=true` to read the full payload, and the `allowClear` confirmation to intentionally
  replace it.
- **Record TTL contract (`records-ttl`)** — sets an absolute `expiresAt` on a TTL-eligible schema and
  shows the validation contract: the schema opt-in requirement, the 10-minute floor, malformed-timestamp
  rejection, and that an upsert which only extends the expiry is applied, not treated as a no-op.
- **Filterable payload projection (`documents-filterable-projection`)** — shows that a large free-text
  field ingests and stays full-text searchable by body, that a schema field must be declared
  `filterable` to be usable as a `?filters=` target (free-text fields are content, not filters), and
  that an oversized declared-filterable value is rejected up front with a clear error.

### Changed

- **File-upload scopes (`documents-upload`)** — extended to show a file uploaded with `scopes`: the
  document carries them, and a scoped token confined to that scope sees the file in search while one
  outside it does not (parity with text ingest).
- **Folder + owner listing (`folders`)** — extended to show `GET /v1/records?folderId=&userId=`
  returning a record that also carries an `orgId`, and a fully-filtered folder feed resuming across
  pages via the cursor.

No SDK pin change — the new examples exercise record TTL / archive / payload-tiering and file-upload
scope ownership, all part of the `@vectros-ai/sdk@^0.34.0` surface already pinned in 0.8.4.

## 0.8.4 — 2026-07-10

### Changed

- **TypeScript examples SDK pin** — bumped the TypeScript examples' `@vectros-ai/sdk`
  dependency range from `^0.33.0` to `^0.34.0` to track the current SDK release
  (additive `scopes` read-back on record/document/folder responses, plus webhooks).
  No example behavior changes.

## 0.8.3 — 2026-07-10

### Added

- **Owner-scope search smoke (`search`)** — a new example proving that a scoped token whose data
  scope opts into tenant-level content (its owner list includes the `null` sentinel alongside its
  own id) sees **owner-less rows in both `TEXT` and `SEMANTIC` search**, together with its own rows,
  while another owner's rows stay excluded. It seeds the three ownership shapes (owner-less,
  self-owned, other-owned) through a root key, waits for indexing, searches through the scoped token,
  and cleans up every seeded row. No SDK pin change.

## 0.8.2 — 2026-07-09

### Changed

- **Models catalog smoke (`models`)** — refreshed for the current inference lineup: `GET /v1/models`
  now lists **Claude Sonnet 5** (replacing the retired `claude-sonnet-4-6` alias) and **Amazon Nova
  Lite**. The per-1k credit-rate assertion is now provider-aware — Anthropic models price output at
  5× input, Amazon Nova at 4× — so the mixed-provider catalog validates. No SDK pin change.

## 0.8.1 — 2026-07-09

### Changed

- **Scoped-token RAG example (`rag`)** — updated to the tightened search/RAG data-scope
  enforcement: retrieval now returns only content the token could read directly, so the
  scoped-token RAG example grants `documents:r` alongside `inference:r`/`search:r`, and a new
  case shows a token with `inference:r`/`search:r` but no read grant grounds on nothing
  (fail-closed). No SDK pin change.

## 0.8.0 — 2026-07-08

Adds runnable TypeScript examples of app-context teardown and exact per-operation
billing. No SDK pin change (the TypeScript examples stay on `@vectros-ai/sdk@^0.33.0`).

### Added

- **App-context teardown (`app-contexts`)** — the TypeScript app-contexts example
  now demonstrates the confirm-gated context delete end to end: it seeds a context
  with real content (a schema, record, folder, and document), issues the delete with
  the required `confirm` echo (and shows the `400` when it is missing or wrong), then
  verifies the content is actually erased — each seeded item returns `404` after the
  delete, rather than only checking that the context reports `purging`.
- **Exact per-operation billing (`billing-exact`)** — a new TypeScript example that
  pins the precise credit cost of an operation: it snapshots `credits.usedMilli`
  before and after a minimal create + delete, showing the charge is exactly
  computable from the published pricing schedule (a write base plus one index
  charge, with deletes billed the same as writes).

## 0.7.0 — 2026-07-06

Examples updated for **Vectros SDK 0.33.0**, adding runnable examples for the
document behaviors introduced across 0.32–0.33. The TypeScript examples pin
`@vectros-ai/sdk@^0.33.0` (was `^0.31.0`).

### Added

- **File-upload text retention (`storeText`)** — a new TypeScript example
  (`documents-storetext`) showing an upload with `storeText: false` (the file is
  indexed and downloadable, but its extracted text is discarded after indexing —
  `/text` 404, `/ask` 409), the default-retain behavior, and that the choice is
  immutable after ingest.
- **File re-upload / re-index** — new TypeScript (`documents-reupload`) and MCP
  (`file-reupload-reindex`) examples that replace a file document's contents by
  re-uploading against the same external ID, re-extracting and re-indexing in place.
- **Document archive / restore** — a new MCP example
  (`document-archive-status`) that toggles a document's lifecycle `status`
  (`ARCHIVED` ↔ `ACTIVE`) to soft-retract and restore it.

### Changed

- **TypeScript** — pinned SDK range bumped `^0.31.0 → ^0.33.0`, and the existing
  document examples updated for the 0.33 request shape (`storeText` is no longer
  sent on text ingest — text bodies are always retained). Python, Java, and CLI
  examples pin their SDKs independently.

### Fixed

- **Cross-context example (Java, Python)** — the document-indexing wait now polls
  the processing `indexStatus` / `index_status` instead of the lifecycle `status`,
  so it no longer times out waiting for a value that field never reports.

## 0.6.0 — 2026-06-30

Examples updated for **Vectros SDK 0.31.0**. The TypeScript examples adopt the
0.31.0 request shape — body-only `create` calls now take a `{ body }` wrapper
(`createX({ body: { … } })`), a consequence of the SDK gaining the optional
`?upsert` parameter on those endpoints. The Python and Java examples are
unchanged (those SDKs kept their existing call shapes). Wire behavior is
identical; only the typed TypeScript call shape changed.

### Changed

- **TypeScript** (`@vectros-ai/sdk` 0.31.0) — body-only creates (`createRecord`,
  `createSchema`, `ingestDocument`, `createUser`, `createOrg`, `createClient`,
  `createFolder`, `createAppContext`) wrapped in `{ body }` per the regenerated
  client; `createScopedKey` (no body) unchanged.

## 0.5.0 — 2026-06-25

Runnable, end-to-end examples for the Vectros API in **TypeScript**, **Python**,
and **Java**, plus the **CLI** and the **MCP server**. Each example runs against
your own account with your own API key.

### Added

- **TypeScript** (`@vectros-ai/sdk`) — records, documents, folders, hybrid search,
  grounded RAG, streaming chat, identity & access, usage and cross-tenant
  reconciliation, and cross-context isolation.
- **Python** (`vectros`) — auth, streaming chat, response envelopes, the error
  contract, and cross-context isolation.
- **Java** (`ai.vectros:vectros-sdk`) — the same cross-language surface.
- **CLI** (`@vectros-ai/cli`) — an interactive walkthrough.
- **MCP server** (`@vectros-ai/mcp-server`) — tool examples over MCP stdio.
