/**
 * The SDK's types for owner limits and published fields carry what the API sends.
 *
 * A `data_scope` maps an owner dimension to a LIST of values, and `null` in that list admits rows with no owner in that
 * dimension. A public record's fields hold any JSON value. The assignments below are the test: this file is type-checked
 * against the installed SDK, so a type that narrows stops it loading. The request test shows the null on the wire.
 *
 * Offline: no credentials and no network.
 */
import type { Vectros } from '@vectros-ai/sdk';
import { VectrosClient } from '@vectros-ai/sdk';

const DATA_SCOPE: NonNullable<Vectros.ScopeClause['data_scope']> = { 'scope:org': ['org_engineering', null] };

describe('owner limits and published fields', () => {
    test('a role is sent with a null in its data_scope', async () => {
        const original = globalThis.fetch;
        let sent = '';
        globalThis.fetch = (async (_url: unknown, init?: { body?: unknown }) => {
            sent = String(init?.body);
            return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
        }) as typeof fetch;
        try {
            const client = new VectrosClient({ token: 'unused', environment: 'http://127.0.0.1:9' });
            await client.auth.createRole({
                contextId: 'app',
                body: { roleId: 'reader', name: 'Reader', scopes: [{ allowed_actions: ['records:r'], data_scope: DATA_SCOPE }] },
            });
        } finally {
            globalThis.fetch = original;
        }
        expect(JSON.parse(sent).scopes[0].data_scope).toEqual(DATA_SCOPE);
    });

    test('a token scope, public fields and changed fields take the values the API uses', () => {
        const scope: Vectros.ScopeRequest = { allowedActions: ['records:r'], dataScope: DATA_SCOPE };
        const record: Vectros.PublicRecordResponse = { fields: { title: 'Open day', seats: 40, free: true, note: null, tags: ['a'] } };
        const changed: Vectros.ChangedField = { name: 'status', sourceVal: 'ACTIVE', targetVal: 3 };
        expect([scope.dataScope?.['scope:org']?.[1], record.fields?.seats, changed.targetVal]).toEqual([null, 40, 3]);
    });
});
