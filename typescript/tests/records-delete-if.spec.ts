/**
 * records-delete-if.spec.ts: the conditional delete, `POST /v1/records/{id}/delete-if`.
 *
 * A delete that names the state it expects cannot destroy a change made since the caller last read the record. The spec checks that:
 *   - a record that no longer meets the condition stays, and the refusal is `409` `DELETE_IF_CONDITION_NOT_MET`;
 *   - a record that meets it is deleted, and deleting it again is `404`;
 *   - a retry under the same `Idempotency-Key` gets the first answer instead of a `404`;
 *   - a request without a condition is refused: it is never an unconditional delete;
 *   - racing an update, exactly one of the two takes effect;
 *   - in a script the condition decides the whole run.
 *
 * It calls the REST API directly, so it runs with any version of the SDK.
 */
import { randomUUID } from 'crypto';
import { client } from '../src/client';
import { rateLimitAwareFetch } from '../src/rateLimitFetch';
import { tryCleanup, uniqueTag } from '../src/helpers';

type Json = Record<string, any>;

async function post(path: string, body: Json, headers: Record<string, string> = {}): Promise<{ status: number; body: Json }> {
    const base = (process.env.VECTROS_API_BASE_URL || '').replace(/\/+$/, '');
    if (!base || !process.env.VECTROS_API_KEY) throw new Error('VECTROS_API_BASE_URL and VECTROS_API_KEY are required');
    const resp = await rateLimitAwareFetch(`${base}${path}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${process.env.VECTROS_API_KEY}`, 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body),
    });
    const text = await resp.text();
    try {
        return { status: resp.status, body: text ? JSON.parse(text) : {} };
    } catch {
        return { status: resp.status, body: { raw: text } };
    }
}

describe('records: conditional delete', () => {
    const typeName = `smoke_deleteif_${uniqueTag()}`.replace(/-/g, '_');
    const recordIds: string[] = [];
    const scriptIds: string[] = [];
    let schemaId: string;

    beforeAll(async () => {
        const schema = await client.schemas.createSchema({ body: {
            typeName,
            displayName: 'Smoke Test Conditional Delete',
            indexMode: 'NONE',
            allowedSurfaces: ['record'],
            fields: [{ fieldId: 'status', fieldType: 'string' }],
        } });
        schemaId = schema.id!;
    });

    afterAll(async () => {
        // Some of these are deleted by the tests; cleaning one up twice is harmless.
        for (const id of recordIds) await tryCleanup(`delete record ${id}`, () => client.records.deleteRecord({ id }));
        for (const id of scriptIds) await tryCleanup(`delete script ${id}`, () => client.scripts.deleteScript({ id }));
        await tryCleanup('delete schema', () => client.schemas.deleteSchema({ id: schemaId }));
    });

    async function application(status: string): Promise<string> {
        const rec = await client.records.createRecord({ body: { typeName, schemaId, payload: { status } } });
        recordIds.push(rec.id!);
        return rec.id!;
    }

    /** Stores `source` as a script and runs it once on record `id`. */
    async function runScript(source: string, id: string): Promise<{ status: number; body: Json }> {
        const name = `smoke_deleteif_${uniqueTag()}`.replace(/-/g, '_');
        const script = await client.scripts.createScript({ name, source });
        scriptIds.push(script.id!);
        return post('/v1/scripts/execute', { scriptRef: { name, version: 'latest' }, input: { id } });
    }

    const isDraft: Json = { where: { status: { eq: 'draft' } } };

    test('a record that no longer meets the condition is not deleted', async () => {
        const id = await application('submitted');
        expect(await post(`/v1/records/${id}/delete-if`, isDraft)).toMatchObject({
            status: 409, body: { errorCode: 'DELETE_IF_CONDITION_NOT_MET' },
        });
        expect((await client.records.getRecord({ id, consistent: true })).payload).toMatchObject({ status: 'submitted' });
    });

    test('a record that meets the condition is deleted, and a retry under its key gets the same answer', async () => {
        const id = await application('draft');
        const key = { 'Idempotency-Key': randomUUID() };
        const first = await post(`/v1/records/${id}/delete-if`, isDraft, key);
        expect(first).toMatchObject({ status: 200, body: { recordId: id, status: 'APPLIED' } });
        await expect(client.records.getRecord({ id, consistent: true })).rejects.toMatchObject({ statusCode: 404 });
        expect(await post(`/v1/records/${id}/delete-if`, isDraft, key)).toEqual(first);
        expect((await post(`/v1/records/${id}/delete-if`, isDraft)).status).toBe(404);
    });

    test('a request without a condition is refused and deletes nothing', async () => {
        const id = await application('draft');
        expect((await post(`/v1/records/${id}/delete-if`, {})).status).toBe(400);
        expect((await post(`/v1/records/${id}/delete-if`, { where: {} })).status).toBe(400);
        expect((await client.records.getRecord({ id, consistent: true })).payload).toMatchObject({ status: 'draft' });
    });

    test('an update that submits the draft and a delete of drafts never both take effect', async () => {
        for (let round = 0; round < 5; round++) {
            const id = await application('draft');
            const [submitted, deleted] = await Promise.all([
                client.records.patchRecord({ id, body: { payload: { status: 'submitted' } } }).then(() => true, () => false),
                post(`/v1/records/${id}/delete-if`, isDraft),
            ]);
            expect(submitted && deleted.status === 200).toBe(false);
            if (submitted) {
                expect(deleted.status).toBe(409);
                expect((await client.records.getRecord({ id, consistent: true })).payload).toMatchObject({ status: 'submitted' });
            }
        }
    });

    test('in a script the condition decides the whole run', async () => {
        const draft = await application('draft');
        const source = `
            vectros.records.deleteIf(input.params.id, { where: { status: { eq: 'draft' } } });
            ({ ok: true });`;
        expect(await runScript(source, draft)).toMatchObject({ status: 200 });
        await expect(client.records.getRecord({ id: draft, consistent: true })).rejects.toMatchObject({ statusCode: 404 });
        const submitted = await application('submitted');
        expect(await runScript(source, submitted)).toMatchObject({ status: 409, body: { errorCode: 'DELETE_IF_CONDITION_NOT_MET' } });
        expect((await client.records.getRecord({ id: submitted, consistent: true })).payload).toMatchObject({ status: 'submitted' });
    });
});
