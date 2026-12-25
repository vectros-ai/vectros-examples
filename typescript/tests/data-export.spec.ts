/**
 * data-export.spec.ts — POST/GET /v1/admin/export (a context export, and a subject export of one person).
 *
 * Exercises the public HTTP contract end to end and checks the artifact itself, not just the status: submit a context export of a
 * throwaway context, poll it to `completed`, download the manifest and the first volume through the links the API returns, and verify
 *   - the manifest names this export and this context, says `complete: true`, and counts exactly the records the test wrote;
 *   - the volume's size is the one the API and the manifest report;
 *   - every manifest entry in that volume is in the tar with the SHA-256 the manifest gives;
 *   - a document created from text has its text in the archive, under `text/`;
 *   - the records' NDJSON holds the test's rows, with the sensitive field masked (the request did not ask to reveal it).
 *
 * SAFETY: `contextScope` names only a context this test creates, so the export reads nothing else of the shared account; the context
 * is removed afterwards. Requires a ROOT api key (the export routes refuse a scoped credential).
 *
 * LIMITS: one tenant or context export runs at a time in each environment and the plan allows each environment a few a day; a subject
 * export runs one at a time per person and counts against its own daily number. A `409 EXPORT_ALREADY_RUNNING` means another export
 * of this account is in flight (a concurrent run of this spec); a `429 EXPORT_DAILY_LIMIT` means the day's exports are used up. Both
 * fail the test with that message rather than passing on nothing.
 *
 * SLOW: an export is an asynchronous job (minutes); `SMOKE_SKIP_SLOW=true` skips it.
 */
import type { Vectros } from '@vectros-ai/sdk';
import { createHash } from 'crypto';
import { gunzipSync } from 'zlib';
import { client, getScopedClient } from '../src/client';
import { uniqueTag, tryCleanup, sleep, SKIP_SLOW, withRateLimitRetry } from '../src/helpers';

interface MintedToken { token: string; expiresAt: number; }
interface ExportVolume { number?: number; fileName?: string; sizeBytes?: number; downloadUrl?: string; }
interface ExportResponse {
    exportJobId?: string;
    status?: 'accepted' | 'processing' | 'completed' | 'failed';
    failureReason?: string;
    downloadUrl?: string;
    volumes?: ExportVolume[];
}
interface ManifestEntry { kind?: string; path?: string; volume?: number; size?: number; sha256?: string; context?: string; source?: string; rows?: number; }
interface Manifest {
    exportId?: string;
    level?: string;
    subject?: { type?: string; id?: string; externalId?: string };
    completenessVerified?: boolean;
    walkProbe?: { result?: string };
    contextsExported?: string[];
    complete?: boolean;
    incompleteReasons?: string[];
    revealSensitive?: boolean;
    sources?: Array<{ context?: string; source?: string; rows?: number }>;
    volumes?: Array<{ number?: number; file?: string; bytes?: number }>;
    entries?: ManifestEntry[];
    unreadableFiles?: unknown[];
    maskedFields?: Array<{ context?: string; schemaId?: string; typeName?: string; fields?: string[] }>;
    excludedFromPersonExport?: {
        overridden?: boolean;
        items?: Array<{ context?: string; source?: string; setting?: string; schemaId?: string; typeName?: string; count?: number }>;
    };
}

/** Budget for the export to reach a terminal status: a context this small exports in well under a minute once a worker picks it up. */
const EXPORT_DONE_TIMEOUT_MS = 900_000;

async function pollExportUntilDone(id: string): Promise<ExportResponse> {
    let deadline = Date.now() + EXPORT_DONE_TIMEOUT_MS;
    let last: ExportResponse = {};
    while (Date.now() < deadline) {
        last = (await withRateLimitRetry(() => client.compliance.getExport({ id }),
            (waitedMs) => { deadline += waitedMs; })) as ExportResponse;
        if (last.status === 'completed' || last.status === 'failed') return last;
        await sleep(10_000);
    }
    throw new Error(`export ${id} did not reach a terminal status within ${EXPORT_DONE_TIMEOUT_MS}ms (last: ${JSON.stringify(last)})`);
}

async function download(url: string): Promise<Buffer> {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
}

/** The entries of a ustar archive (pax `x` headers applied to the path of the entry that follows), path -> content. */
function readTar(buf: Buffer): Map<string, Buffer> {
    const out = new Map<string, Buffer>();
    let off = 0;
    let paxPath: string | undefined;
    while (off + 512 <= buf.length) {
        const header = buf.subarray(off, off + 512);
        if (header.every((b) => b === 0)) break;   // end-of-archive
        const field = (start: number, len: number) => header.subarray(start, start + len).toString('utf8').replace(/\0.*$/s, '');
        const size = parseInt(field(124, 12).trim() || '0', 8);
        const type = String.fromCharCode(header[156] || 0x30);
        const prefix = field(345, 155);
        const name = prefix ? `${prefix}/${field(0, 100)}` : field(0, 100);
        const body = buf.subarray(off + 512, off + 512 + size);
        if (type === 'x') {
            const m = /\d+ path=([^\n]*)\n/.exec(body.toString('utf8'));
            paxPath = m ? m[1] : undefined;
        } else {
            out.set(paxPath ?? name, Buffer.from(body));
            paxPath = undefined;
        }
        off += 512 + Math.ceil(size / 512) * 512;
    }
    return out;
}

describe('data export', () => {
    const contextsToRemove: string[] = [];
    afterAll(async () => {
        for (const id of contextsToRemove) {
            await tryCleanup('context', () => client.auth.deleteAppContext({ contextId: id, confirm: id }));
        }
    });

    (SKIP_SLOW ? test.skip : test)('a context export completes, and its manifest, volume and rows are what the context holds', async () => {
        const ctxId = ('export' + uniqueTag()).slice(0, 31);
        contextsToRemove.push(ctxId);
        await client.auth.createAppContext({ body: { contextId: ctxId, name: 'data-export spec' } });

        // An identity-less token confined to the new context (no owner stamped) seeds its schema and rows.
        const bootstrap = (await client.auth.mintToken({
            contextId: ctxId, scope: { allowedActions: ['schemas:c', 'schemas:r', 'records:c', 'records:r', 'documents:c', 'documents:r'] },
        })) as MintedToken;
        const ctxApi = getScopedClient(bootstrap.token);

        const recordType = `smoke_export_${uniqueTag()}`;
        const schema = await ctxApi.schemas.createSchema({ body: {
            typeName: recordType, displayName: 'Export Probe', indexMode: 'NONE',
            allowedSurfaces: ['record'],
            fields: [
                { fieldId: 'note', fieldType: 'string', required: false },
                { fieldId: 'secret', fieldType: 'string', required: false, sensitive: true },
            ],
        } });
        const written: string[] = [];
        for (let i = 0; i < 3; i++) {
            const r = await ctxApi.records.createRecord({ body: {
                typeName: recordType, schemaId: schema.id!, payload: { note: `row ${i}`, secret: `do-not-export-${i}` },
            } });
            written.push(r.id!);
        }
        // a document created from text: its text is not on the exported row, so the archive carries it as a file of its own
        const text = `A note exported with its text: Grüße, 本文 (${uniqueTag()})`;
        const doc = await ctxApi.documents.ingestDocument({ body: { title: 'Export Probe Note', text, indexMode: 'NONE' } });

        let submitted: ExportResponse;
        try {
            submitted = (await client.compliance.createExport({ scope: 'tenant', contextScope: [ctxId] })) as ExportResponse;
        } catch (e) {
            const err = e as { statusCode?: number; body?: { errorCode?: string } };
            if (err.statusCode === 409 || err.statusCode === 429) {
                throw new Error(`the export was refused with ${err.statusCode} ${err.body?.errorCode ?? ''}: another export of this account `
                    + 'is running, or the plan\'s exports for the day are used up. Re-run later; this is not a pass.');
            }
            throw e;
        }
        const id = submitted.exportJobId!;
        expect(id).toBeTruthy();
        expect(['accepted', 'processing']).toContain(submitted.status);

        const done = await pollExportUntilDone(id);
        expect(done.failureReason).toBeUndefined();
        expect(done.status).toBe('completed');
        expect(done.downloadUrl).toBeTruthy();
        expect(done.volumes?.length).toBeGreaterThanOrEqual(1);

        const manifest = JSON.parse((await download(done.downloadUrl!)).toString('utf8')) as Manifest;
        expect(manifest.exportId).toBe(id);
        expect(manifest.contextsExported).toEqual([ctxId]);
        expect(manifest.incompleteReasons).toEqual([]);
        expect(manifest.complete).toBe(true);
        expect(manifest.revealSensitive).toBe(false);
        // the masked fields are listed, so a reader knows this export cannot restore them
        expect(manifest.maskedFields?.some((f) => f.typeName === recordType && (f.fields ?? []).includes('secret'))).toBe(true);
        const recordRows = (manifest.sources ?? []).filter((s) => s.context === ctxId && s.source === 'records')
            .reduce((n, s) => n + (s.rows ?? 0), 0);
        expect(recordRows).toBe(written.length);

        // the first volume: the size the API and the manifest give, and every entry the manifest places in it, byte for byte
        const vol = done.volumes!.find((v) => v.number === 1)!;
        const tar = await download(vol.downloadUrl!);
        expect(tar.length).toBe(vol.sizeBytes);
        expect(manifest.volumes?.find((v) => v.number === 1)?.bytes).toBe(tar.length);
        const files = readTar(tar);
        const inVolume = (manifest.entries ?? []).filter((e) => e.volume === 1);
        expect(inVolume.length).toBeGreaterThan(0);
        for (const e of inVolume) {
            const content = files.get(e.path!);
            expect(content).toBeDefined();
            expect(content!.length).toBe(e.size);
            expect(createHash('sha256').update(content!).digest('hex')).toBe(e.sha256);
        }

        // the text document: one entry of its own, holding exactly the text it was created from
        const texts = inVolume.filter((e) => e.kind === 'text');
        expect(texts.map((e) => e.path)).toEqual([`text/${ctxId}/${doc.id}.txt`]);
        expect(files.get(texts[0].path!)!.toString('utf8')).toBe(text);

        // the records themselves: this test's three rows, the sensitive value masked
        const rows: Array<Record<string, unknown>> = [];
        for (const e of inVolume.filter((x) => x.source === 'records' && x.context === ctxId)) {
            for (const line of gunzipSync(files.get(e.path!)!).toString('utf8').split('\n')) {
                if (line.trim()) rows.push(JSON.parse(line));
            }
        }
        expect(rows.map((r) => r.id).sort()).toEqual([...written].sort());
        for (const r of rows) {
            const payload = r.payload as Record<string, unknown>;
            expect(String(payload.note)).toMatch(/^row \d$/);
            expect(payload.secret).toBe('[redacted]');   // masked, not dropped
        }
    }, EXPORT_DONE_TIMEOUT_MS + 300_000);

    (SKIP_SLOW ? test.skip : test)('a subject export holds the person\'s own and shared rows, and no one else\'s', async () => {
        const ctxId = ('exportsubj' + uniqueTag()).slice(0, 31);
        contextsToRemove.push(ctxId);
        await client.auth.createAppContext({ body: { contextId: ctxId, name: 'data-export spec (subject)' } });
        const subject = await client.identity.createUser({ body: { externalId: 'export-subject-' + uniqueTag() } });
        const org = await client.identity.createEntity({ namespace: 'org', body: {
            externalId: 'export-org-' + uniqueTag(), name: 'Export Spec Org',
        } });
        // two clauses: the sole row (userId only) and the shared row (userId + scope:org)
        await client.auth.createAccessProfile({ contextId: ctxId, body: {
            principalId: `usr_${subject.id}`,
            scopes: [
                { allowed_actions: ['records:c', 'records:r', 'schemas:r'],
                    data_scope: { userId: [subject.id!] } as unknown as Vectros.ScopeClause['data_scope'] },
                { allowed_actions: ['records:c'],
                    data_scope: { userId: [subject.id!], 'scope:org': [org.id!] } as unknown as Vectros.ScopeClause['data_scope'] },
            ],
        } });
        const minted = await client.auth.createScopedKey({
            keyName: 'export-subject-' + uniqueTag(), tenantId: process.env.VECTROS_LIVE_TENANT_ID!, contextId: ctxId, userId: subject.id!,
        });
        const subjectApi = getScopedClient(minted.rawKey!);
        const bootstrap = (await client.auth.mintToken({
            contextId: ctxId, scope: { allowedActions: ['schemas:c', 'schemas:r', 'records:c', 'records:r'] },
        })) as MintedToken;
        const ownerlessApi = getScopedClient(bootstrap.token);
        const recordType = `smoke_export_subj_${uniqueTag()}`;
        const schema = await ownerlessApi.schemas.createSchema({ body: {
            typeName: recordType, displayName: 'Subject Export Probe', indexMode: 'NONE', allowedSurfaces: ['record'],
            fields: [{ fieldId: 'note', fieldType: 'string', required: false }],
        } });
        const sole = await subjectApi.records.createRecord({ body: { typeName: recordType, schemaId: schema.id!, payload: { note: 'sole' } } });
        const shared = await subjectApi.records.createRecord({ body: {
            typeName: recordType, schemaId: schema.id!, payload: { note: 'shared with org' }, scopes: [`org:${org.id}`],
        } });
        // created inside the try, so a failure part-way still cleans up what was made
        const excludedType = `smoke_export_excl_${uniqueTag()}`;
        let excludedSchemaId: string | undefined;
        let excludedRowId: string | undefined;
        let notTheirsId: string | undefined;
        try {
            // a type the account leaves out of a person's export: the subject's row of it is counted, not exported
            excludedSchemaId = (await ownerlessApi.schemas.createSchema({ body: {
                typeName: excludedType, displayName: 'Excluded From Person Export', indexMode: 'NONE', allowedSurfaces: ['record'],
                fields: [{ fieldId: 'note', fieldType: 'string', required: false }],
            } })).id!;
            // setting it needs the root key (or the provisioning capability); the context's own token is refused
            await client.schemas.updateSchema({ id: excludedSchemaId,
                body: { excludeFromPersonExport: true } as Parameters<typeof client.schemas.updateSchema>[0]['body'] });
            excludedRowId = (await subjectApi.records.createRecord({ body: {
                typeName: excludedType, schemaId: excludedSchemaId, payload: { note: 'left out on purpose' },
            } })).id!;
            // a row of nobody in the same context: must not be in the person's export
            notTheirsId = (await ownerlessApi.records.createRecord({ body: {
                typeName: recordType, schemaId: schema.id!, payload: { note: 'not the subject\'s' },
            } })).id!;

            let submitted: ExportResponse;
            try {
                submitted = (await client.compliance.createExport({
                    scope: 'subject', subjectType: 'user', externalId: subject.externalId!, contextScope: [ctxId],
                })) as ExportResponse;
            } catch (e) {
                const err = e as { statusCode?: number; body?: { errorCode?: string } };
                if (err.statusCode === 409 || err.statusCode === 429) {
                    throw new Error(`the export was refused with ${err.statusCode} ${err.body?.errorCode ?? ''}: another export of this `
                        + 'person is running, or the plan\'s subject exports for the day are used up. Re-run later; this is not a pass.');
                }
                throw e;
            }
            const done = await pollExportUntilDone(submitted.exportJobId!);
            expect(done.failureReason).toBeUndefined();
            expect(done.status).toBe('completed');

            const manifest = JSON.parse((await download(done.downloadUrl!)).toString('utf8')) as Manifest;
            expect(manifest.level).toBe('subject');
            expect(manifest.subject?.type).toBe('user');
            expect(manifest.subject?.id).toBe(subject.id);
            expect(manifest.complete).toBe(true);
            expect(manifest.completenessVerified).toBe(false);   // the independent check covers whole contexts, not one person
            expect(manifest.walkProbe?.result).toBe('not_applicable');

            const rows: Array<Record<string, unknown>> = [];
            const identity: Array<Record<string, unknown>> = [];
            for (const vol of done.volumes ?? []) {
                const files = readTar(await download(vol.downloadUrl!));
                for (const e of (manifest.entries ?? []).filter((x) => x.volume === vol.number && x.kind !== 'file')) {
                    const target = e.source === 'records' ? rows : e.source === 'identity' ? identity : null;
                    if (!target) continue;
                    for (const line of gunzipSync(files.get(e.path!)!).toString('utf8').split('\n')) {
                        if (line.trim()) target.push(JSON.parse(line));
                    }
                }
            }
            expect(rows.map((r) => r.id).sort()).toEqual([sole.id, shared.id].sort());
            expect(rows.map((r) => r.id)).not.toContain(notTheirsId);
            expect(rows.map((r) => r.id)).not.toContain(excludedRowId);
            // the manifest names the type left out, with its count, and the export stays complete
            expect(manifest.excludedFromPersonExport?.overridden).toBe(false);
            expect(manifest.excludedFromPersonExport?.items).toEqual([
                { context: ctxId, source: 'records', setting: 'schema', schemaId: excludedSchemaId, typeName: excludedType, count: 1 },
            ]);
            expect(identity.map((r) => r.id)).toEqual([subject.id]);
        } finally {
            await tryCleanup('sole record', () => client.records.deleteRecord({ id: sole.id! }));
            await tryCleanup('shared record', () => client.records.deleteRecord({ id: shared.id! }));
            if (notTheirsId) await tryCleanup('ownerless record', () => client.records.deleteRecord({ id: notTheirsId! }));
            if (excludedRowId) await tryCleanup('excluded record', () => client.records.deleteRecord({ id: excludedRowId! }));
            await tryCleanup('schema', () => client.schemas.deleteSchema({ id: schema.id! }));
            if (excludedSchemaId) await tryCleanup('excluded schema', () => client.schemas.deleteSchema({ id: excludedSchemaId! }));
            await tryCleanup('subject user', () => client.identity.deleteUser({ id: subject.id! }));
            await tryCleanup('org entity', () => client.identity.deleteEntity({ namespace: 'org', id: org.id! }));
            if (minted.keyId) await tryCleanup('subject key', () => client.auth.revokeScopedKey({ keyId: minted.keyId! }));
            await tryCleanup('access profile', () =>
                client.auth.deleteAccessProfile({ contextId: ctxId, principalId: `usr_${subject.id}` }));
        }
    }, EXPORT_DONE_TIMEOUT_MS + 300_000);

    test('a subject export of an unknown person is refused', async () => {
        await expect(client.compliance.createExport({ scope: 'subject', subjectType: 'user', externalId: 'nobody-' + uniqueTag() }))
            .rejects.toMatchObject({ statusCode: 400 });
    });

    // includeTypes is checked before any export is created, so these spend none of the day's exports
    type CreateExportBody = Parameters<typeof client.compliance.createExport>[0];
    interface Refusal { statusCode?: number; body?: { errorCode?: string; types?: string[] } }
    async function refusal(body: Record<string, unknown>): Promise<Refusal> {
        try {
            await client.compliance.createExport(body as CreateExportBody);
        } catch (e) {
            return e as Refusal;
        }
        throw new Error('the export was accepted; expected a 400');
    }

    test('includeTypes: an empty list, a malformed name and more than 50 names are refused', async () => {
        for (const includeTypes of [[], ['not a type name'], Array.from({ length: 51 }, (_, i) => `t${i}`)]) {
            expect((await refusal({ scope: 'tenant', includeTypes })).statusCode).toBe(400);
        }
    });

    test('includeTypes: a type no exported context has is refused, and named', async () => {
        const ctxId = ('exporttypes' + uniqueTag()).slice(0, 31);
        contextsToRemove.push(ctxId);
        await client.auth.createAppContext({ body: { contextId: ctxId, name: 'data-export spec (types)' } });
        const missing = `smoke_no_such_type_${uniqueTag()}`;
        const r = await refusal({ scope: 'tenant', contextScope: [ctxId], includeTypes: [missing] });
        expect(r.statusCode).toBe(400);
        expect(r.body?.errorCode).toBe('EXPORT_TYPE_UNKNOWN');
        expect(r.body?.types).toEqual([missing]);
    });

    test('includeTypes: on a subject export, a type excluded from person exports is refused unless overridden', async () => {
        const ctxId = ('exporttypex' + uniqueTag()).slice(0, 31);
        contextsToRemove.push(ctxId);
        await client.auth.createAppContext({ body: { contextId: ctxId, name: 'data-export spec (excluded type)' } });
        const subject = await client.identity.createUser({ body: { externalId: 'export-types-' + uniqueTag() } });
        const bootstrap = (await client.auth.mintToken({
            contextId: ctxId, scope: { allowedActions: ['schemas:c', 'schemas:r'] },
        })) as MintedToken;
        const excludedType = `smoke_export_typex_${uniqueTag()}`;
        let schemaId: string | undefined;
        try {
            schemaId = (await getScopedClient(bootstrap.token).schemas.createSchema({ body: {
                typeName: excludedType, displayName: 'Excluded Type Probe', indexMode: 'NONE', allowedSurfaces: ['record'],
                fields: [{ fieldId: 'note', fieldType: 'string', required: false }],
            } })).id!;
            await client.schemas.updateSchema({ id: schemaId,
                body: { excludeFromPersonExport: true } as Parameters<typeof client.schemas.updateSchema>[0]['body'] });
            const r = await refusal({
                scope: 'subject', subjectType: 'user', externalId: subject.externalId!, contextScope: [ctxId], includeTypes: [excludedType],
            });
            expect(r.statusCode).toBe(400);
            expect(r.body?.errorCode).toBe('EXPORT_TYPE_EXCLUDED');
            expect(r.body?.types).toEqual([excludedType]);
        } finally {
            if (schemaId) await tryCleanup('excluded schema', () => client.schemas.deleteSchema({ id: schemaId! }));
            await tryCleanup('subject user', () => client.identity.deleteUser({ id: subject.id! }));
        }
    });

    test('a request for version history is refused', async () => {
        await expect(client.compliance.createExport({ scope: 'tenant', includeAuditHistory: true }))
            .rejects.toMatchObject({ statusCode: 400 });
    });
});
