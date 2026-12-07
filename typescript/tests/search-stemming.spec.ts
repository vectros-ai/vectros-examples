/**
 * search-stemming.spec.ts — a keyword search also matches other forms of a word: `invoice` finds a record that says
 * `invoicing`, and `stemming: false` turns that off for one search.
 *
 * Content is indexed twice, exactly and stemmed, and a TEXT search asks for both. This spec checks, against the
 * deployed search engine, that both query shapes are accepted and do what they say:
 *   1. AND: every word must be present, so `<tag> invoice` finds the record only through its stemmed form;
 *   2. the same search with `stemming: false` matches exactly, so it does not find it;
 *   3. PHRASE: `invoice organization` finds `invoicing organizations` with the words in order.
 * Each search is scoped to content created since the spec started, and the unique tag keeps other content out.
 */
import { client } from '../src/client';
import { uniqueTag, pollUntilIndexed, pollUntilSearchable, tryCleanup, withRateLimitRetry } from '../src/helpers';

describe('search — stemming', () => {
    let schemaId: string;
    let recordType: string;
    let testStartedAt: string;
    let recordId: string | undefined;
    let tag: string;

    beforeAll(async () => {
        testStartedAt = new Date().toISOString();
        recordType = `smoke_stemming_${uniqueTag()}`;
        const schema = await client.schemas.createSchema({ body: {
            typeName: recordType,
            displayName: 'Smoke Test Stemming',
            indexMode: 'TEXT',
            allowedSurfaces: ['record'],
            fields: [{ fieldId: 'body', fieldType: 'string', required: true, searchable: true }],
        } });
        schemaId = schema.id!;

        // letters only, so the tag is one word to both the exact and the stemmed index
        tag = 'stemsmoke' + uniqueTag().replace(/[^a-z0-9]/gi, '').toLowerCase().replace(/[0-9]/g, (d) => 'abcdefghij'[Number(d)]);
        const rec = await client.records.createRecord({ body: {
            typeName: recordType,
            schemaId,
            payload: { body: `${tag} We are invoicing organizations monthly.` },
        } });
        recordId = rec.id!;
        await pollUntilIndexed(recordId, 'record');
        await pollUntilSearchable(tag, recordId, 30_000, 'TEXT', testStartedAt);
    }, 120_000);

    afterAll(async () => {
        if (recordId) await tryCleanup(`delete record ${recordId}`, () => client.records.deleteRecord({ id: recordId! }));
        await tryCleanup('delete schema', () => client.schemas.deleteSchema({ id: schemaId }));
    });

    async function ids(body: Record<string, unknown>): Promise<string[]> {
        const res = await withRateLimitRetry(() => client.search.content({
            mode: 'TEXT', limit: 20, createdAfter: testStartedAt, ...body,
        } as any));
        return (res.results ?? []).map((r: any) => r.documentId).filter(Boolean);
    }

    test('AND finds the record through the stemmed form of a word', async () => {
        expect(await ids({ query: `${tag} invoice`, textMode: 'AND' })).toContain(recordId);
    });

    test('stemming false matches exactly, so the other form is not found', async () => {
        expect(await ids({ query: `${tag} invoice`, textMode: 'AND', stemming: false })).not.toContain(recordId);
        // positive control: the exact word still matches with stemming off
        expect(await ids({ query: `${tag} invoicing`, textMode: 'AND', stemming: false })).toContain(recordId);
    });

    test('PHRASE matches the stemmed words in order', async () => {
        expect(await ids({ query: 'invoice organization', textMode: 'PHRASE', slop: 0 })).toContain(recordId);
        expect(await ids({ query: 'organization invoice', textMode: 'PHRASE', slop: 0 })).not.toContain(recordId);
    });
});
