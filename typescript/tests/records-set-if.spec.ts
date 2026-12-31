/**
 * records-set-if.spec.ts: the conditional set, `POST /v1/records/{id}/set-if`.
 *
 * Several workers try to claim one job at the same moment. The write names the state it expects, so exactly one claim succeeds
 * and the others are refused with `SET_IF_CONDITION_NOT_MET`. No worker reads the job first. The spec then checks that:
 *   - the winner's values are the stored ones, and the lookup on the changed field finds the job under its new state;
 *   - a retry under the same `Idempotency-Key` gets the first answer instead of a refusal;
 *   - a request without a condition is refused, and changes nothing;
 *   - in a script the condition decides the whole run: when it fails, nothing the script wrote is saved;
 *   - a script can test a record it does not write (`records.check`), and mark a condition as worth a new run (`retryable`).
 *
 * It calls the REST API directly, so it runs with any version of the SDK.
 */
import { randomUUID } from 'crypto';
import { client } from '../src/client';
import { rateLimitAwareFetch } from '../src/rateLimitFetch';
import { sleep, tryCleanup, uniqueTag } from '../src/helpers';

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

describe('records: conditional set', () => {
    const typeName = `smoke_setif_${uniqueTag()}`.replace(/-/g, '_');
    const recordIds: string[] = [];
    const scriptIds: string[] = [];
    let schemaId: string;

    beforeAll(async () => {
        const schema = await client.schemas.createSchema({ body: {
            typeName,
            displayName: 'Smoke Test Conditional Set',
            indexMode: 'NONE',
            allowedSurfaces: ['record'],
            fields: [
                { fieldId: 'state', fieldType: 'string' },
                { fieldId: 'worker', fieldType: 'string' },
            ],
            lookupFields: [{ fieldName: 'state' }],
        } });
        schemaId = schema.id!;
    });

    afterAll(async () => {
        for (const id of recordIds) await tryCleanup(`delete record ${id}`, () => client.records.deleteRecord({ id }));
        for (const id of scriptIds) await tryCleanup(`delete script ${id}`, () => client.scripts.deleteScript({ id }));
        await tryCleanup('delete schema', () => client.schemas.deleteSchema({ id: schemaId }));
    });

    async function job(): Promise<string> {
        const rec = await client.records.createRecord({ body: { typeName, schemaId, payload: { state: 'ready' } } });
        recordIds.push(rec.id!);
        return rec.id!;
    }

    /** Stores `source` as a script and runs it once on record `id`. */
    async function runScript(source: string, id: string): Promise<{ status: number; body: Json }> {
        const name = `smoke_setif_${uniqueTag()}`.replace(/-/g, '_');
        const script = await client.scripts.createScript({ name, source });
        scriptIds.push(script.id!);
        return post('/v1/scripts/execute', { scriptRef: { name, version: 'latest' }, input: { id } });
    }

    async function lookedUp(state: string, id: string): Promise<boolean> {
        const page = await post('/v1/records/lookup', { type: typeName, field: 'state', value: state });
        expect(page.status).toBe(200);
        return (page.body.data as Json[]).some((r) => r.id === id);
    }

    const claim = (worker: string): Json => ({ set: { state: 'claimed', worker }, where: { state: { eq: 'ready' } } });

    /** One claim, sent again (up to 5 times) only when the answer says nothing was decided: a conflict, not a refusal. */
    async function claimAs(id: string, worker: string): Promise<{ status: number; body: Json }> {
        const key = { 'Idempotency-Key': randomUUID() };
        for (let attempt = 1; ; attempt++) {
            const r = await post(`/v1/records/${id}/set-if`, claim(worker), key);
            if (r.status !== 409 || r.body.errorCode === 'SET_IF_CONDITION_NOT_MET' || attempt === 5) return r;
            await sleep(200 * attempt);
        }
    }

    test('of five workers claiming one job at once, exactly one succeeds', async () => {
        const id = await job();
        const workers = ['w1', 'w2', 'w3', 'w4', 'w5'];
        const answers = await Promise.all(workers.map((w) => claimAs(id, w)));

        const winners = workers.filter((_, i) => answers[i].status === 200);
        expect(winners).toHaveLength(1);
        for (const a of answers.filter((r) => r.status !== 200)) {
            expect(a).toMatchObject({ status: 409, body: { errorCode: 'SET_IF_CONDITION_NOT_MET' } });
        }
        const stored = await client.records.getRecord({ id, consistent: true });
        expect(stored.payload).toMatchObject({ state: 'claimed', worker: winners[0] });

        // The lookup follows the change, out of the old state and into the new; its index can be a moment behind the write.
        let moved = false;
        for (let i = 0; i < 20 && !moved; i++) {
            moved = (await lookedUp('claimed', id)) && !(await lookedUp('ready', id));
            if (!moved) await sleep(500);
        }
        expect(moved).toBe(true);
    });

    test('a retry under the same Idempotency-Key gets the first answer', async () => {
        const id = await job();
        const key = { 'Idempotency-Key': randomUUID() };
        const first = await post(`/v1/records/${id}/set-if`, claim('w1'), key);
        expect(first).toMatchObject({ status: 200, body: { recordId: id, status: 'APPLIED' } });
        expect(await post(`/v1/records/${id}/set-if`, claim('w1'), key)).toEqual(first);
        // Control: without the key the same request is refused, because the job is no longer ready.
        expect(await post(`/v1/records/${id}/set-if`, claim('w1'))).toMatchObject({
            status: 409, body: { errorCode: 'SET_IF_CONDITION_NOT_MET' },
        });
    });

    test('a request without a condition is refused and changes nothing', async () => {
        const id = await job();
        expect((await post(`/v1/records/${id}/set-if`, { set: { state: 'claimed' } })).status).toBe(400);
        expect((await post(`/v1/records/${id}/set-if`, { set: { state: 'claimed' }, where: {} })).status).toBe(400);
        expect((await client.records.getRecord({ id, consistent: true })).payload).toMatchObject({ state: 'ready' });
    });

    test('in a script the condition decides the whole run', async () => {
        const id = await job();
        const second = await job();
        const source = `
            vectros.records.setIf(input.params.id, { set: { state: 'claimed' }, where: { state: { eq: 'ready' } } });
            vectros.records.update('${second}', { payload: { worker: 'script' } });
            ({ ok: true });`;
        expect(await runScript(source, id)).toMatchObject({ status: 200 });
        expect((await client.records.getRecord({ id, consistent: true })).payload).toMatchObject({ state: 'claimed' });

        const third = await job();
        const again = await runScript(source.replace(second, third), id);
        expect(again).toMatchObject({ status: 409, body: { errorCode: 'SET_IF_CONDITION_NOT_MET' } });
        expect((await client.records.getRecord({ id: third, consistent: true })).payload).not.toHaveProperty('worker');
    });

    test('in a script a check guards the writes without writing the checked record', async () => {
        const guard = await job();
        const target = await job();
        const source = (state: string, more: string): string => `
            vectros.records.check(input.params.id, { where: { state: { eq: '${state}' } }${more} });
            vectros.records.update('${target}', { payload: { worker: 'checked' } });
            ({ ok: true });`;
        const before = await client.records.getRecord({ id: guard, consistent: true });

        expect(await runScript(source('claimed', ''), guard)).toMatchObject({ status: 409, body: { errorCode: 'CHECK_CONDITION_NOT_MET' } });
        expect(await runScript(source('claimed', ', retryable: true'), guard)).toMatchObject({
            status: 409, body: { errorCode: 'CONCURRENT_MODIFICATION' },
        });
        expect((await client.records.getRecord({ id: target, consistent: true })).payload).not.toHaveProperty('worker');

        expect(await runScript(source('ready', ''), guard)).toMatchObject({ status: 200 });
        expect((await client.records.getRecord({ id: target, consistent: true })).payload).toMatchObject({ worker: 'checked' });
        expect((await client.records.getRecord({ id: guard, consistent: true })).version).toBe(before.version);
    });
});
