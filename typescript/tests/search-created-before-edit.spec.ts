/**
 * search-created-before-edit.spec.ts — `createdBefore` filters on when content was CREATED, not on when it was last
 * indexed: a record created before the bound and edited (re-indexed) well after it is still returned.
 *
 * Before this was fixed, the keyword engine filtered on the index time, so the edit moved the record out of every
 * `createdBefore` earlier than the edit. The edit here lands more than a minute after creation, past the 30-second
 * clock-skew allowance either side of the bound, so only a filter on the creation time can keep the record.
 * The bound is the record's own createdAt plus a margin, which the time between creating a record and creating its
 * search entry fits within.
 */
import { client } from '../src/client';
import { uniqueTag, pollUntilIndexed, pollUntilSearchable, tryCleanup, withRateLimitRetry } from '../src/helpers';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('search — createdBefore keeps a record edited after the bound', () => {
    let schemaId: string;
    let recordType: string;
    let testStartedAt: string;
    const recordIds: string[] = [];

    beforeAll(async () => {
        testStartedAt = new Date().toISOString();
        recordType = `smoke_createdbefore_${uniqueTag()}`;
        const schema = await client.schemas.createSchema({ body: {
            typeName: recordType,
            displayName: 'Smoke Test createdBefore After Edit',
            indexMode: 'TEXT',
            allowedSurfaces: ['record'],
            fields: [
                { fieldId: 'title', fieldType: 'string', required: true, searchable: true },
                { fieldId: 'body', fieldType: 'string', required: true, searchable: true },
            ],
        } });
        schemaId = schema.id!;
    });

    afterAll(async () => {
        for (const id of recordIds) {
            await tryCleanup(`delete record ${id}`, () => client.records.deleteRecord({ id }));
        }
        await tryCleanup('delete schema', () => client.schemas.deleteSchema({ id: schemaId }));
    });

    test('a record created before createdBefore and edited after it is still found', async () => {
        const phrase = 'CREATEDBEFORE_' + uniqueTag().replace(/-/g, '_');
        const rec = await client.records.createRecord({ body: {
            typeName: recordType,
            schemaId,
            payload: { title: 'created before', body: phrase },
        } });
        recordIds.push(rec.id!);
        await pollUntilIndexed(rec.id!, 'record');
        await pollUntilSearchable(phrase, rec.id!, 30_000, 'TEXT', testStartedAt);

        const created = await client.records.getRecord({ id: rec.id! });
        const createdAtMs = Date.parse(String(created.createdAt));
        expect(Number.isFinite(createdAtMs)).toBe(true);
        const createdBefore = new Date(createdAtMs + 20_000).toISOString();

        // the edit lands more than a minute after the bound's 30-second allowance
        await sleep(Math.max(0, createdAtMs + 20_000 + 30_000 + 15_000 - Date.now()));
        await client.records.updateRecord({
            id: rec.id!,
            body: { typeName: recordType, schemaId, payload: { title: 'created before (edited)', body: phrase } },
        });
        await pollUntilIndexed(rec.id!, 'record');
        // positive control: the edited record is searchable at all (no time bound)
        await pollUntilSearchable(phrase, rec.id!, 30_000, 'TEXT', testStartedAt);

        // the assertion: createdBefore between the create and the edit still returns it
        let ids: string[] = [];
        const deadline = Date.now() + 30_000;
        while (Date.now() < deadline) {
            const res = await withRateLimitRetry(() => client.search.content({
                query: phrase, mode: 'TEXT', limit: 100, createdAfter: testStartedAt, createdBefore,
            } as any));
            ids = (res.results ?? []).map((r: any) => r.documentId).filter(Boolean);
            if (ids.includes(rec.id!)) break;
            await sleep(1_000);
        }
        expect(ids).toContain(rec.id!);
    }, 240_000);
});
