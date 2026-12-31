/**
 * records-masked-update.spec.ts: read a record, change one field, write the whole record back, without losing a
 * sensitive value the caller cannot see.
 *
 * A credential without the reveal permission reads a sensitive field as `[redacted]`. When it sends that text back
 * in an update, the platform keeps the stored value: the ordinary read, change and write works without that
 * permission too.
 */
import { client, getScopedClient } from '../src/client';
import { tryCleanup, uniqueTag } from '../src/helpers';

describe('a masked value sent back on an update', () => {
    const recordType = `smoke_maskedupdate_${uniqueTag()}`;
    const accountNumber = `acct-${uniqueTag()}`;
    let schemaId: string | undefined;
    let recordId: string | undefined;

    beforeAll(async () => {
        const schema = await client.schemas.createSchema({ body: {
            typeName: recordType,
            displayName: 'Smoke Masked Update Record',
            indexMode: 'NONE',
            allowedSurfaces: ['record'],
            fields: [
                { fieldId: 'status', fieldType: 'string' },
                { fieldId: 'accountNumber', fieldType: 'string', sensitive: true },
            ],
        } });
        schemaId = schema.id!;
        const created = await client.records.createRecord({ body: {
            typeName: recordType, schemaId, payload: { status: 'new', accountNumber },
        } });
        recordId = created.id!;
    });

    afterAll(async () => {
        if (recordId) await tryCleanup('delete record', () => client.records.deleteRecord({ id: recordId! }));
        if (schemaId) await tryCleanup('delete schema', () => client.schemas.deleteSchema({ id: schemaId! }));
    });

    test('keeps the stored value and applies the other change', async () => {
        // `records:r` and `records:u` read and update; showing sensitive values would need `records:rs`.
        const minted = (await client.auth.mintToken({
            scope: { allowedActions: ['records:r', 'records:u', 'schemas:r'] },
        })) as { token: string };
        const editor = getScopedClient(minted.token);

        const read = await editor.records.getRecord({ id: recordId! });
        const payload = read.payload as Record<string, unknown>;
        expect(payload).toEqual({ status: 'new', accountNumber: '[redacted]' });

        await editor.records.updateRecord({ id: recordId!, body: {
            typeName: recordType, schemaId, payload: { ...payload, status: 'checked' },
        } });

        // This suite's own key may see sensitive values, so it can check what is stored.
        const stored = await client.records.getRecord({ id: recordId! });
        expect(stored.payload).toEqual({ status: 'checked', accountNumber });
    });
});
