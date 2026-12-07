/**
 * data-export.spec.ts — POST/GET /v1/admin/export (a context export).
 *
 * Exercises the public HTTP contract end to end and checks the artifact itself, not just the status: submit a context export of a
 * throwaway context, poll it to `completed`, download the manifest and the first volume through the links the API returns, and verify
 *   - the manifest names this export and this context, says `complete: true`, and counts exactly the records the test wrote;
 *   - the volume's size is the one the API and the manifest report;
 *   - every manifest entry in that volume is in the tar with the SHA-256 the manifest gives;
 *   - the records' NDJSON holds the test's rows, with the sensitive field masked (the request did not ask to reveal it).
 *
 * SAFETY: `contextScope` names only a context this test creates, so the export reads nothing else of the shared account; the context
 * is removed afterwards. Requires a ROOT api key (the export routes refuse a scoped credential).
 *
 * LIMITS: one export runs at a time in each environment and the plan allows each environment a few a day. A `409 export_already_running` means another export
 * of this account is in flight (a concurrent run of this spec); a `429 export_daily_limit` means the day's exports are used up. Both
 * fail the test with that message rather than passing on nothing.
 *
 * SLOW: an export is an asynchronous job (minutes); `SMOKE_SKIP_SLOW=true` skips it.
 */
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
    contextsExported?: string[];
    complete?: boolean;
    incompleteReasons?: string[];
    revealSensitive?: boolean;
    sources?: Array<{ context?: string; source?: string; rows?: number }>;
    volumes?: Array<{ number?: number; file?: string; bytes?: number }>;
    entries?: ManifestEntry[];
    unreadableFiles?: unknown[];
    maskedFields?: Array<{ context?: string; schemaId?: string; typeName?: string; fields?: string[] }>;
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
            contextId: ctxId, scope: { allowedActions: ['schemas:c', 'schemas:r', 'records:c', 'records:r'] },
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

    test('a request for version history is refused', async () => {
        await expect(client.compliance.createExport({ scope: 'tenant', includeAuditHistory: true }))
            .rejects.toMatchObject({ statusCode: 400 });
    });
});
