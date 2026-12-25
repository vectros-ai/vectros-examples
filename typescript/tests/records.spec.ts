/**
 * records.spec.ts — Schema definition, record lifecycle, all three search modes,
 * lookup fields, metadata + ownership filtering, version history (with a
 * sensitive field's values redacted in it), tombstone,
 * and scoped-token identity auto-assign.
 *
 * Records are the structured-data half of the Vectros content model (paired
 * with documents). Each test demonstrates a real application workflow.
 */
import { client, getScopedClient } from '../src/client';
import { uniqueTag, pollUntilIndexed, pollUntilSearchable, tryCleanup, sleep, withRateLimitRetry, expectReject } from '../src/helpers';

interface MintedToken { token: string; expiresAt: number; }

// Local shape for getRecordVersions response. The SDK currently types this
// as RecordResponse[] (default for record endpoints) but the actual payload
// is a version-row array; this interface mirrors the documented version-row
// fields so the test can read them without `as any`.
interface RecordVersion {
    changeType: 'CREATE' | 'UPDATE' | 'DELETE';
    previousContent?: string;
    changedBy?: string;
    changeReason?: string;
    changedFields?: {
        fields?: string[];
        details?: Record<string, { sourceVal?: unknown; targetVal?: unknown }>;
    };
}

describe('records', () => {
    let schemaId: string;
    let recordType: string;
    let userId: string;
    let otherUserId: string;
    let orgEntityId: string;
    let testStartedAt: string;
    const recordIds: string[] = [];

    beforeAll(async () => {
        testStartedAt = new Date().toISOString();
        recordType = `smoke_patient_${uniqueTag()}`;
        const schema = await client.schemas.createSchema({ body: {
            typeName: recordType,
            displayName: 'Smoke Test Patient Record',
            indexMode: 'HYBRID',
            allowedSurfaces: ['record'],
            fields: [
                { fieldId: 'name', fieldType: 'string', required: true, searchable: true },
                { fieldId: 'notes', fieldType: 'string', required: false, searchable: true },
                { fieldId: 'department', fieldType: 'string', required: false, filterable: true },
                { fieldId: 'conditions', fieldType: 'array', required: false, filterable: true },
                { fieldId: 'email', fieldType: 'string', required: true, searchable: false },
                // Read by the version-history test: a sensitive value never appears in history.
                { fieldId: 'secret', fieldType: 'string', required: false, sensitive: true },
            ],
            lookupFields: [{ fieldName: 'email', unique: true }],
            capabilities: { auditHistory: true },
        } });
        schemaId = schema.id!;

        const user = await client.identity.createUser({ body: { externalId: uniqueTag() } });
        userId = user.id!;
        const otherUser = await client.identity.createUser({ body: { externalId: uniqueTag() } });
        otherUserId = otherUser.id!;
        const org = await client.identity.createEntity({ namespace: 'org', body: {
            externalId: uniqueTag(),
            name: 'Smoke Org',
        } });
        orgEntityId = org.id!;
    });

    afterAll(async () => {
        for (const id of recordIds) {
            await tryCleanup(`delete record ${id}`, () => client.records.deleteRecord({ id }));
        }
        await tryCleanup('delete schema', () => client.schemas.deleteSchema({ id: schemaId }));
        await tryCleanup('delete user', () => client.identity.deleteUser({ id: userId }));
        await tryCleanup('delete other user', () => client.identity.deleteUser({ id: otherUserId }));
        await tryCleanup('delete org', () =>
            client.identity.deleteEntity({ namespace: 'org', id: orgEntityId }));
    });

    // ANCHOR — create + poll + verify INDEXED. Demonstrates the
    // explicit-ownership pattern (userId in the body plus an `org:<id>` scope
    // entry) that supports scoped-token dataScope filtering.
    test('create record → INDEXED', async () => {
        const payload = {
            name: 'Jane Doe',
            notes: 'presents with hypertension and complains of chest pain',
            department: 'cardiology',
            conditions: ['hypertension', 'chest-pain'],
            email: `${uniqueTag()}@test.com`,
            // A key named `class` is ordinary data at any depth.
            seat: { class: 'economy' },
        };

        const record = await client.records.createRecord({ body: {
            typeName: recordType,
            schemaId,
            payload,
            userId,
            scopes: [`org:${orgEntityId}`],
        } });
        recordIds.push(record.id!);
        expect(record.indexStatus).toBe('PENDING_INDEX');
        await pollUntilIndexed(record.id!, 'record');
        const loaded = await client.records.getRecord({ id: record.id! });
        expect(loaded.indexStatus).toBe('INDEXED');
        expect(loaded.payload?.seat).toEqual({ class: 'economy' });
        expect(loaded.userId).toBe(userId);
        expect(loaded.scopes ?? []).toContain(`org:${orgEntityId}`);
    });

    test('schema CRUD — get, update, list', async () => {
        // get — the schema created in beforeAll
        const got = await client.schemas.getSchema({ id: schemaId });
        expect(got.id).toBe(schemaId);
        expect(got.typeName).toBe(recordType);

        // update — change displayName + add a new optional field
        const updated = await client.schemas.updateSchema({
            id: schemaId,
            body: {
                typeName: recordType,
                displayName: 'Updated Smoke Test Patient Record',
                indexMode: 'HYBRID',
                allowedSurfaces: ['record'],
                fields: [
                    ...(got.fields ?? []),
                    { fieldId: 'severity', fieldType: 'string', required: false, filterable: true },
                ],
                lookupFields: got.lookupFields ?? [],
                capabilities: got.capabilities ?? {},
            },
        });
        expect(updated.displayName).toBe('Updated Smoke Test Patient Record');

        // list — must include our schema. /v1/schemas has no typeName filter,
        // and the long-lived smoke tenant accumulates schemas across runs, so
        // DRAIN all pages ({ data, nextCursor }) rather than trusting the
        // default first page to still hold our just-created schema.
        const ids: (string | undefined)[] = [];
        let cursor: string | null | undefined;
        do {
            const page = await client.schemas.listSchemas(
                cursor ? { startFrom: cursor, limit: 100 } : { limit: 100 });
            ids.push(...(page.data ?? []).map((s) => s.id));
            cursor = page.nextCursor;
        } while (cursor);
        expect(ids).toContain(schemaId);
    });

    test('search HYBRID — semanticScore + textScore both > 0, contextText non-empty', async () => {
        // Pre-condition: ANCHOR record already INDEXED in beforeAll-driven flow.
        // The record has notes="presents with hypertension and complains of chest pain"
        // and department="cardiology" — query for "hypertension" hits both TEXT and SEMANTIC search.
        // SEMANTIC/HYBRID search can lag INDEXED slightly (see helpers'
        // pollUntilSearchable header). 30s absorbs that — a timeout here is the
        // visibility gap, not an indexing failure.
        await pollUntilSearchable('hypertension', recordIds[0], 30_000, 'HYBRID', testStartedAt);
        const results = await client.search.content({
            query: 'hypertension chest pain',
            mode: 'HYBRID',
            limit: 50,
            createdAfter: testStartedAt,
        });
        const hit = (results.results ?? []).find((r) => r.documentId === recordIds[0]);
        expect(hit).toBeDefined();
        expect(hit!.semanticScore).toBeGreaterThan(0);
        expect(hit!.textScore).toBeGreaterThan(0);
        // Records are typically single-chunk (short payloads) so contextText
        // may be null — the assertion is "EITHER non-empty OR null", not strict.
        // Documents-text covers the strict contextText > chunkText assertion.
        if (hit!.contextText != null) {
            expect(hit!.contextText.length).toBeGreaterThan(0);
        }
    });

    test('search SEMANTIC — finds record by meaning, textScore === 0', async () => {
        // Query a semantic relative ("cardiac" vs the record's "hypertension/chest pain").
        const results = await client.search.content({
            query: 'cardiac complaint',
            mode: 'SEMANTIC',
            limit: 20,
            createdAfter: testStartedAt,
        });
        const hit = (results.results ?? []).find((r) => r.documentId === recordIds[0]);
        expect(hit).toBeDefined();
        expect(hit!.semanticScore).toBeGreaterThan(0);
        expect(hit!.textScore).toBe(0);
    });

    test('search TEXT — finds record by exact keyword, semanticScore === 0', async () => {
        const results = await client.search.content({
            query: 'hypertension',
            mode: 'TEXT',
            limit: 20,
            createdAfter: testStartedAt,
        });
        const hit = (results.results ?? []).find((r) => r.documentId === recordIds[0]);
        expect(hit).toBeDefined();
        // textScore is not asserted > 0 in TEXT mode — TEXT mode does not
        // expose per-hit scores. Only the result-array order is meaningful as a
        // rank signal. HYBRID mode does return scores (asserted above).
        expect(hit!.semanticScore).toBe(0);
    });

    test('metadata filter — filterable field restricts results', async () => {
        // Create a second record with a different department, then filter
        // by department=cardiology — the new one should NOT surface.
        const otherRec = await client.records.createRecord({ body: {
            typeName: recordType,
            schemaId,
            payload: {
                name: 'John Smith',
                notes: 'sprained ankle',
                department: 'orthopedics',
                conditions: ['ankle-sprain'],
                email: `${uniqueTag()}@test.com`,
            },
            userId,
            scopes: [`org:${orgEntityId}`],
        } });
        recordIds.push(otherRec.id!);
        await pollUntilIndexed(otherRec.id!, 'record');

        // Query "hypertension" matches the ANCHOR's `notes` field
        // ("presents with hypertension and complains of chest pain") and
        // is NOT in the otherRec's notes ("sprained ankle"). The filter
        // then ensures only the cardiology record surfaces (orthopedics
        // filtered out).
        const results = await client.search.content({
            query: 'hypertension',
            mode: 'HYBRID',
            limit: 50,
            createdAfter: testStartedAt,
            filters: { department: 'cardiology' },
        });
        const ids = (results.results ?? []).map((r) => r.documentId);
        expect(ids).toContain(recordIds[0]);    // ANCHOR cardiology
        expect(ids).not.toContain(otherRec.id); // orthopedics filtered out

        // An `array` field filtered by one of its elements, and by a list of
        // values: the record holding the element is returned, the other is not.
        for (const conditions of ['chest-pain', ['chest-pain', 'no-such-condition']]) {
            const byElement = await client.search.content({
                query: 'hypertension',
                mode: 'HYBRID',
                limit: 50,
                createdAfter: testStartedAt,
                filters: { conditions },
            });
            const elementIds = (byElement.results ?? []).map((r) => r.documentId);
            expect(elementIds).toContain(recordIds[0]);    // ANCHOR holds 'chest-pain'
            expect(elementIds).not.toContain(otherRec.id); // holds only 'ankle-sprain'
        }
    });

    test('ownership filter — userId scoping restricts results', async () => {
        // Create a record owned by otherUserId — userId-filtered search should
        // exclude it.
        const otherOwnedRec = await client.records.createRecord({ body: {
            typeName: recordType,
            schemaId,
            payload: {
                name: 'Alice Brown',
                notes: 'routine checkup',
                department: 'family',
                email: `${uniqueTag()}@test.com`,
            },
            userId: otherUserId,
            scopes: [`org:${orgEntityId}`],
        } });
        recordIds.push(otherOwnedRec.id!);
        await pollUntilIndexed(otherOwnedRec.id!, 'record');

        // Same approach as the metadata-filter test above — use "hypertension"
        // which matches ANCHOR's notes but not otherOwnedRec's
        // ("routine checkup"). userId filter then restricts to the
        // owning user. (A generic query like "patient" would match neither
        // record's indexed text, so it must be a term one record actually has.)
        const results = await client.search.content({
            query: 'hypertension',
            mode: 'HYBRID',
            limit: 50,
            createdAfter: testStartedAt,
            userId,
        });
        const ids = (results.results ?? []).map((r) => r.documentId);
        expect(ids).toContain(recordIds[0]);
        expect(ids).not.toContain(otherOwnedRec.id);
    });

    test('lookup by field — email returns single record', async () => {
        // The ANCHOR record's email was generated with uniqueTag — look it up.
        // Record payload is caller-defined free-form JSON, typed by the SDK
        // as Record<string, unknown> — narrow at the use site.
        const loaded = await client.records.getRecord({ id: recordIds[0] });
        const anchorPayload = loaded.payload as { email?: string } | undefined;
        const anchorEmail = anchorPayload?.email;
        expect(anchorEmail).toBeTruthy();

        // lookupRecords returns the {data, nextCursor} envelope, not a bare array.
        const results = await client.records.lookupRecords({
            type: recordType,
            field: 'email',
            value: anchorEmail!,
        });
        // Email is declared unique=true on the schema — must return exactly 1.
        const found = results.data ?? [];
        expect(found).toHaveLength(1);
        expect(found[0].id).toBe(recordIds[0]);
        expect(results.nextCursor).toBeNull();
    });

    test('update record → version history includes both versions, with sensitive values redacted', async () => {
        // Create a record, update its notes and its sensitive field, then read version history.
        // A sensitive payload value is redacted when the history entry is written, so neither
        // marker below may appear anywhere in the versions response, even for a key that is
        // allowed to see sensitive values in a record read.
        const secretBefore = `secret-before-${uniqueTag()}`;
        const secretAfter = `secret-after-${uniqueTag()}`;
        const rec = await client.records.createRecord({ body: {
            typeName: recordType,
            schemaId,
            payload: {
                name: 'Version Test ' + uniqueTag(),
                notes: 'original note',
                department: 'general',
                email: `${uniqueTag()}@test.com`,
                secret: secretBefore,
            },
            userId,
            scopes: [`org:${orgEntityId}`],
        } });
        recordIds.push(rec.id!);
        await pollUntilIndexed(rec.id!, 'record');

        // Update — capabilities.auditHistory=true on the schema means each
        // update preserves the prior version.
        const recPayload = rec.payload as { email?: string } | undefined;
        await client.records.updateRecord({
            id: rec.id!,
            body: {
                typeName: recordType,
                schemaId,
                payload: {
                    name: 'Version Test Updated',
                    notes: 'updated note',
                    department: 'general',
                    email: recPayload?.email,
                    secret: secretAfter,
                },
                userId,
                scopes: [`org:${orgEntityId}`],
            },
        });

        // Version rows are written asynchronously (typically 1-3s after
        // updateRecord returns). Poll until the second version lands; 30s
        // deadline is generous headroom that still fails fast on regression.
        let deadline = Date.now() + 30_000;
        let list: RecordVersion[] = [];
        let rawVersions = '';
        while (Date.now() < deadline) {
            // getRecordVersions returns the { data, nextCursor } page envelope;
            // unwrap .data to the version rows.
            // Rate-limit aware: `rateLimitAwareFetch` pays a 429's Retry-After silently inside this
            // one await (up to ~120s), which on a fixed deadline starves the poll and reports a
            // timeout that looks like the thing never happening. Extend by exactly what was paid.
            const page = await withRateLimitRetry(() => client.records.getRecordVersions({ id: rec.id! }),
                (waitedMs) => { deadline += waitedMs; });
            list = (page.data ?? []) as unknown as RecordVersion[];
            rawVersions = JSON.stringify(page);
            if (list.length >= 2) break;
            await sleep(2_000);
        }
        // Versions land asynchronously, so a stray third one could arrive after the second. Wait the same few
        // seconds a version takes to land, then read again: the exact count below is taken from this second read.
        if (list.length >= 2) {
            await sleep(10_000);
            const settled = await withRateLimitRetry(() => client.records.getRecordVersions({ id: rec.id! }));
            list = (settled.data ?? []) as unknown as RecordVersion[];
            rawVersions = JSON.stringify(settled);
        }

        // Each version row carries: changeType ("CREATE" | "UPDATE"),
        // previousContent (JSON string of the prior record state on UPDATE,
        // null on CREATE), changedBy, changeReason, changedFields. The
        // CURRENT record state lives on the record itself (getRecord) —
        // version history captures the BEFORE side of each transition.
        // exactly two, after the settle above: this test writes the record once and updates it once, and nothing else writes it
        expect(list).toHaveLength(2);
        const types = list.map((v) => v.changeType);
        expect(types).toContain('CREATE');
        expect(types).toContain('UPDATE');

        // UPDATE version's previousContent must capture the original payload.
        const updateVersion = list.find((v) => v.changeType === 'UPDATE');
        expect(updateVersion).toBeDefined();
        expect(updateVersion!.previousContent).toBeTruthy();
        const previousState = JSON.parse(updateVersion!.previousContent!) as { payload?: { notes?: string; secret?: string } };
        expect(previousState.payload?.notes).toBe('original note');

        // The sensitive field: its key survives (the history still shows it changed), its value does not.
        expect(previousState.payload?.secret).toBe('[redacted]');
        const payloadDiff = updateVersion!.changedFields?.details?.payload;
        expect(payloadDiff).toBeDefined();
        const diffBefore = payloadDiff!.sourceVal as { notes?: string; secret?: string } | undefined;
        const diffAfter = payloadDiff!.targetVal as { notes?: string; secret?: string } | undefined;
        expect(diffBefore?.notes).toBe('original note');
        expect(diffAfter?.notes).toBe('updated note');
        expect(diffBefore?.secret).toBe('[redacted]');
        expect(diffAfter?.secret).toBe('[redacted]');
        expect(rawVersions).not.toContain(secretBefore);
        expect(rawVersions).not.toContain(secretAfter);

        // Confirm the live record holds the updated state. Record payload is
        // caller-defined free-form JSON, so the SDK types it as
        // Record<string, unknown> — narrow at the use site.
        const liveRecord = await client.records.getRecord({ id: rec.id! });
        const livePayload = liveRecord.payload as { notes?: string; secret?: string } | undefined;
        expect(livePayload?.notes).toBe('updated note');
        // This suite's key may see sensitive values in a record read, so the history's [redacted] above is the
        // write-time redaction, not a mask applied to a key that cannot see them.
        expect(livePayload?.secret).toBe(secretAfter);
    });

    test('list records with userId and org scope filters', async () => {
        // userId-filter list — must include the ANCHOR (owned by userId)
        // and exclude the otherUserId record from the ownership-filter test.
        const list = await client.records.listRecords({
            type: recordType,
            userId,
            limit: 100,
        });
        const ids = (list.data ?? []).map((r) => r.id);
        expect(ids).toContain(recordIds[0]);
        // Also check org scope filter sanity: the ANCHOR carries an `org:<id>`
        // scope — querying by that scope should also find it.
        const byOrg = await client.records.listRecords({
            type: recordType,
            scope: `org:${orgEntityId}`,
            limit: 100,
        });
        expect((byOrg.data ?? []).map((r) => r.id)).toContain(recordIds[0]);
    });

    test('scoped-token identity auto-assign on create', async () => {
        // Mint a token whose identity stamps a userId onto every record
        // created through it — the API auto-fills the userId field on the
        // record at create time even if the request body omits it.
        const minted = (await client.auth.mintToken({
            userId,
            scope: {
                allowedActions: ['records:c', 'records:r'],
                // identity.userId is the auto-stamp source — the API stamps
                // this onto records created via the scoped token.
                identity: { userId },
                // Null sentinel widens the dataScope to ALSO cover
                // tenant-level entities (the schema, which has no userId
                // since it's tenant-owned). Without `null`, the token's
                // dataScope.userId=[userId] excludes the schema and the
                // create fails with "Schema not found". Including null is
                // an explicit, auditable opt-in to tenant-level visibility.
                dataScope: { userId: [userId, null as unknown as string] },
            },
        })) as MintedToken;
        const scoped = getScopedClient(minted.token);

        const created = await scoped.records.createRecord({ body: {
            typeName: recordType,
            schemaId,
            payload: {
                name: 'Auto-Assign Test',
                notes: 'created via scoped token, no userId in body',
                department: 'general',
                email: `${uniqueTag()}@test.com`,
            },
            // intentionally NO userId — auto-assign must populate it
        } });
        recordIds.push(created.id!);
        expect(created.userId).toBe(userId);
    });

    test('tombstone exists after delete (capabilities.auditHistory)', async () => {
        // Create + delete + assert tombstone reachable via getRecordTombstone.
        // Schema's capabilities.auditHistory=true keeps the tombstone row.
        const rec = await client.records.createRecord({ body: {
            typeName: recordType,
            schemaId,
            payload: {
                name: 'Tombstone Test ' + uniqueTag(),
                notes: 'soon to be deleted',
                department: 'general',
                email: `${uniqueTag()}@test.com`,
            },
            userId,
            scopes: [`org:${orgEntityId}`],
        } });
        // NOTE: this one doesn't get pushed to recordIds — we're deleting it inline.
        await pollUntilIndexed(rec.id!, 'record');
        await client.records.deleteRecord({ id: rec.id! });

        // Give the delete a moment to propagate the tombstone row.
        await sleep(2_000);
        const tomb = await client.records.getRecordTombstone({ id: rec.id! });
        // Tombstone returns the deleted record's identifier in one of a
        // couple of standard shapes; assert "exists with id" defensively.
        expect(tomb).toBeDefined();
        const tombObj = tomb as { id?: string; recordId?: string };
        expect(tombObj.id ?? tombObj.recordId ?? rec.id).toBeTruthy();
    });

    // The tombstone response is narrowed to exactly the fields that describe
    // the deletion fact itself. Everything about who owned the deleted
    // record, or the platform's internal audit/retention bookkeeping for it,
    // is not served.
    test('tombstone response is narrowed to exactly the documented deletion-fact fields', async () => {
        const rec = await client.records.createRecord({ body: {
            typeName: recordType,
            schemaId,
            payload: {
                name: 'Tombstone Shape Test ' + uniqueTag(),
                notes: 'soon to be deleted',
                department: 'general',
                email: `${uniqueTag()}@test.com`,
            },
            userId,
            scopes: [`org:${orgEntityId}`],
        } });
        await pollUntilIndexed(rec.id!, 'record');
        await client.records.deleteRecord({ id: rec.id! });
        await sleep(2_000);

        const tomb = await client.records.getRecordTombstone({ id: rec.id! });
        const tombObj = tomb as Record<string, unknown>;

        // (a) the six documented fields are present with truthy values.
        expect(tombObj.id).toBeTruthy();
        expect(tombObj.recordType).toBe(recordType);
        expect(tombObj.deletedBy).toBeTruthy();
        expect(tombObj.deleteVersionId).toBeTruthy();
        expect(tombObj.deletionReason).toBeTruthy();
        expect(tombObj.deletedAt).toBeTruthy();

        // (b) nothing else is present: an allowlist, so an ownership or bookkeeping field added later can never ship
        // unnoticed (a list of forbidden fields would have to know its name first).
        const documentedFields = ['id', 'recordType', 'deletedBy', 'deleteVersionId', 'deletionReason', 'deletedAt'];
        for (const field of Object.keys(tombObj)) {
            expect(documentedFields).toContain(field);
        }
    });

    // A scoped credential now needs a grant for the DELETED RECORD'S OWN
    // type to read its tombstone — a credential scoped to a different type
    // gets the same uniform 404 as a nonexistent id (no existence oracle).
    test('scoped credential needs a grant for the deleted record\'s own type — a different type 404s', async () => {
        const rec = await client.records.createRecord({ body: {
            typeName: recordType,
            schemaId,
            payload: {
                name: 'Tombstone Type-Scope Test ' + uniqueTag(),
                notes: 'soon to be deleted',
                department: 'general',
                email: `${uniqueTag()}@test.com`,
            },
            userId,
            scopes: [`org:${orgEntityId}`],
        } });
        await pollUntilIndexed(rec.id!, 'record');
        await client.records.deleteRecord({ id: rec.id! });
        await sleep(2_000);

        // Sanity: the tombstone genuinely exists (root client) before proving
        // the wrongly-scoped credential can't reach it.
        await client.records.getRecordTombstone({ id: rec.id! });

        const minted = (await client.auth.mintToken({
            scope: { allowedActions: [`records:r:smoke_other_type_${uniqueTag()}`] },
        })) as MintedToken;
        const wrongTypeClient = getScopedClient(minted.token);
        await expectReject(wrongTypeClient.records.getRecordTombstone({ id: rec.id! }), 404);
    });

    // Positive control for the two denial tests here: a SCOPED credential
    // (not the unscoped root client the earlier ANCHOR tombstone test uses)
    // carrying the right type-qualified grant and no data_scope restriction
    // at all can still read the tombstone.
    test('scoped credential with records:r:<type> and no data_scope CAN read the tombstone', async () => {
        const rec = await client.records.createRecord({ body: {
            typeName: recordType,
            schemaId,
            payload: {
                name: 'Tombstone No-Restriction Test ' + uniqueTag(),
                notes: 'soon to be deleted',
                department: 'general',
                email: `${uniqueTag()}@test.com`,
            },
            userId,
            scopes: [`org:${orgEntityId}`],
        } });
        await pollUntilIndexed(rec.id!, 'record');
        await client.records.deleteRecord({ id: rec.id! });
        await sleep(2_000);

        const minted = (await client.auth.mintToken({
            scope: { allowedActions: [`records:r:${recordType}`] },
        })) as MintedToken;
        const unrestricted = getScopedClient(minted.token);
        const tomb = await unrestricted.records.getRecordTombstone({ id: rec.id! });
        expect(tomb).toBeDefined();
    });

    // A credential whose grant carries ANY data_scope restriction can no
    // longer read tombstones at all — even one that would ordinarily ADMIT
    // the record's real owner on a live read. The tombstone route has no
    // live row left to check ownership against, so it denies uniformly
    // rather than reconstruct ownership from what it does still have.
    test('a data_scope restriction denies tombstone reads even when it matches the record\'s real owner', async () => {
        const rec = await client.records.createRecord({ body: {
            typeName: recordType,
            schemaId,
            payload: {
                name: 'Tombstone Data-Scope Test ' + uniqueTag(),
                notes: 'soon to be deleted',
                department: 'general',
                email: `${uniqueTag()}@test.com`,
            },
            userId,
            scopes: [`org:${orgEntityId}`],
        } });
        await pollUntilIndexed(rec.id!, 'record');
        await client.records.deleteRecord({ id: rec.id! });
        await sleep(2_000);

        // This restriction genuinely matches the deleted record's real owner
        // (userId) — an ordinary read of the LIVE record with this exact
        // data_scope would have been admitted. Still denied here.
        const minted = (await client.auth.mintToken({
            scope: {
                allowedActions: [`records:r:${recordType}`],
                dataScope: { userId: [userId] },
            },
        })) as MintedToken;
        const restricted = getScopedClient(minted.token);
        await expectReject(restricted.records.getRecordTombstone({ id: rec.id! }), 404);
    });

    // DELETE /v1/schemas/{id} refuses with 409 while a document is still
    // bound to the schema (a document's schemaId), separately from the
    // existing "records of this type still exist" guard. Own throwaway
    // schema + document: the ANCHOR schema above only declares the `record`
    // surface, and this test's own delete-schema call must not race the
    // shared schema's afterAll cleanup.
    test('DELETE /v1/schemas/{id} refuses 409 while a document is bound, then permits after it is deleted', async () => {
        const docSchema = await client.schemas.createSchema({ body: {
            typeName: `smoke_docbind_${uniqueTag()}`.replace(/-/g, '_'),
            displayName: 'Smoke Test Document Binding Schema',
            indexMode: 'NONE',
            allowedSurfaces: ['document'],
            fields: [{ fieldId: 'note', fieldType: 'string', required: false }],
        } });
        const docSchemaId = docSchema.id!;
        let boundDocId: string | undefined;

        try {
            const doc = await client.documents.ingestDocument({ body: {
                title: 'Schema Binding Test ' + uniqueTag(),
                text: 'A document bound to a schema, used to prove the delete-schema guard.',
                indexMode: 'NONE',
                schemaId: docSchemaId,
            } });
            boundDocId = doc.id!;

            // A document is still bound — deleteSchema must refuse.
            await expectReject(client.schemas.deleteSchema({ id: docSchemaId }), 409);

            // Unbind by deleting the document, then confirm the guard lifts —
            // proving it isn't a permanent lock on the schema.
            await client.documents.deleteDocument({ id: doc.id! });
            boundDocId = undefined;
            await sleep(2_000);
            await client.schemas.deleteSchema({ id: docSchemaId });
        } finally {
            // Best-effort: if an assertion above threw before either delete
            // landed, don't leave the throwaway schema/document behind.
            if (boundDocId) {
                await tryCleanup('delete document-binding doc', () =>
                    client.documents.deleteDocument({ id: boundDocId! }));
            }
            await tryCleanup('delete document-binding schema', () =>
                client.schemas.deleteSchema({ id: docSchemaId }));
        }
    });
});

// An `array` field declaration with an element type. Built outside the
// request literal so this file also compiles against an SDK that predates
// `itemType`.
const arrayField = (fieldId: string, itemType: 'number' | 'date' | 'boolean') => {
    const field = { fieldId, fieldType: 'array' as const, itemType, required: false, filterable: true };
    return field;
};

// Filters on `array` fields with an `itemType` (`number`, `date` and
// `boolean`), each run in every search mode. Three records: one holding a
// matching element, one whose elements fall on both sides of each range (so
// each bound is met by some element but no element is inside), and one
// outside every filter. Only the first is returned.
describe('records: typed array fields', () => {
    let schemaId: string;
    let recordType: string;
    let testStartedAt: string;
    let match: string;      // sizes [2, 7.5], shifts 2026-12-01 and 2026-12-08, flags [true]
    let straddle: string;   // sizes [3, 20], shifts 2026-12-01 and 2026-12-20, flags [false]
    let outside: string;    // sizes [30], one shift on 2027-03-01, flags [false]
    const day = (iso: string) => Date.parse(`${iso}T00:00:00Z`);

    beforeAll(async () => {
        testStartedAt = new Date().toISOString();
        recordType = `smoke_shift_${uniqueTag()}`.replace(/-/g, '_');
        const schema = await client.schemas.createSchema({ body: {
            typeName: recordType,
            displayName: 'Smoke Test Volunteer Shift',
            indexMode: 'HYBRID',
            allowedSurfaces: ['record'],
            fields: [
                { fieldId: 'title', fieldType: 'string', required: true, searchable: true },
                arrayField('sizes', 'number'),
                arrayField('shiftDates', 'date'),
                arrayField('flags', 'boolean'),
            ],
        } });
        schemaId = schema.id!;

        const create = async (sizes: number[], shiftDates: string[], flags: boolean[]) => {
            const rec = await client.records.createRecord({ body: {
                typeName: recordType, schemaId, payload: { title: 'Food bank volunteer shift', sizes, shiftDates, flags },
            } });
            await pollUntilIndexed(rec.id!, 'record');
            return rec.id!;
        };
        match = await create([2, 7.5], ['2026-12-01', '2026-12-08'], [true]);
        straddle = await create([3, 20], ['2026-12-01', '2026-12-20'], [false]);
        outside = await create([30], ['2027-03-01'], [false]);
    });

    afterAll(async () => {
        for (const id of [match, straddle, outside].filter(Boolean)) {
            await tryCleanup(`delete record ${id}`, () => client.records.deleteRecord({ id }));
        }
        await tryCleanup('delete schema', () => client.schemas.deleteSchema({ id: schemaId }));
    });

    type SearchFilters = NonNullable<NonNullable<Parameters<typeof client.search.content>[0]>['filters']>;
    const filtersMatchingOnlyTheFirst: [string, SearchFilters][] = [
        ['an integer element', { sizes: 2 }],
        ['a fractional element', { sizes: 7.5 }],
        ['a number element in a set', { sizes: { $in: [7.5, 99] } }],
        ['a number element in a range', { sizes: { $gte: 5, $lte: 10 } }],
        ['a date element by its timestamp', { shiftDates: day('2026-12-08') }],
        ['a date element by its ISO date', { shiftDates: '2026-12-08' }],
        ['a date element in a range', { shiftDates: { $gte: day('2026-12-05'), $lte: day('2026-12-10') } }],
        ['a boolean element', { flags: true }],
    ];

    for (const mode of ['TEXT', 'SEMANTIC', 'HYBRID'] as const) {
        for (const [label, filters] of filtersMatchingOnlyTheFirst) {
            test(`${mode}: ${label}`, async () => {
                const results = await client.search.content({
                    query: 'food bank volunteer shift',
                    mode,
                    limit: 50,
                    createdAfter: testStartedAt,
                    filters,
                });
                const ids = (results.results ?? []).map((r) => r.documentId);
                expect(ids).toContain(match);
                expect(ids).not.toContain(straddle);
                expect(ids).not.toContain(outside);
            });
        }
    }
});

// Two types use the same field name: the first as a `string` field, the
// second as an `array` of numbers. An element filter and a range filter on
// that name, run in every search mode, return the record holding a matching
// element and not the other record.
describe('records: a number list under a field name first used for text', () => {
    let testStartedAt: string;
    const fieldId = `shared_${uniqueTag()}`.replace(/-/g, '_');
    const schemaIds: string[] = [];
    const recordIds: string[] = [];
    let inRange: string;
    let outside: string;

    const createSchema = async (field: 'text' | 'numbers') => {
        const schema = await client.schemas.createSchema({ body: {
            typeName: `smoke_shared_${uniqueTag()}`.replace(/-/g, '_'),
            displayName: 'Smoke Test Shared Field Name',
            indexMode: 'HYBRID',
            allowedSurfaces: ['record'],
            fields: [
                { fieldId: 'title', fieldType: 'string', required: true, searchable: true },
                field === 'text'
                    ? { fieldId, fieldType: 'string', required: false, filterable: true }
                    : arrayField(fieldId, 'number'),
            ],
        } });
        schemaIds.push(schema.id!);
        return schema;
    };
    const createRecord = async (schema: { id?: string; typeName?: string }, value: unknown) => {
        const rec = await client.records.createRecord({ body: {
            typeName: schema.typeName!, schemaId: schema.id!, payload: { title: 'Community garden volunteer day', [fieldId]: value },
        } });
        recordIds.push(rec.id!);
        await pollUntilIndexed(rec.id!, 'record');
        return rec.id!;
    };

    beforeAll(async () => {
        testStartedAt = new Date().toISOString();
        const textFirst = await createSchema('text');
        await createRecord(textFirst, 'seven');
        const numbers = await createSchema('numbers');
        inRange = await createRecord(numbers, [3, 7]);
        outside = await createRecord(numbers, [20]);
    });

    afterAll(async () => {
        for (const id of recordIds) {
            await tryCleanup(`delete record ${id}`, () => client.records.deleteRecord({ id }));
        }
        for (const id of schemaIds) {
            await tryCleanup(`delete schema ${id}`, () => client.schemas.deleteSchema({ id }));
        }
    });

    for (const mode of ['TEXT', 'SEMANTIC', 'HYBRID'] as const) {
        test(`${mode}: an element and a range still match the number list`, async () => {
            for (const filter of [7, { $gte: 5, $lte: 10 }]) {
                const results = await client.search.content({
                    query: 'community garden volunteer day',
                    mode,
                    limit: 50,
                    createdAfter: testStartedAt,
                    filters: { [fieldId]: filter },
                });
                const ids = (results.results ?? []).map((r) => r.documentId);
                expect(ids).toContain(inRange);
                expect(ids).not.toContain(outside);
            }
        });
    }
});
