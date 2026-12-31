/**
 * records-restore.spec.ts: undo a change to a record with its version history.
 *
 * An update that changes a record of a type that keeps audit history leaves an entry in its version history.
 * `restoreRecordVersion` takes the id of one of those entries and puts the record's payload back to what it was
 * just before that change. Sensitive fields are not restored: each keeps its current value. The restore is an
 * ordinary update: the record keeps its id, and the restore gets an entry of its own, so it can be undone too.
 */
import type { Vectros } from '@vectros-ai/sdk';
import { client } from '../src/client';
import { pollUntil, tryCleanup, uniqueTag } from '../src/helpers';

describe('restore a record from its version history', () => {
    const recordType = `smoke_restore_${uniqueTag()}`;
    let schemaId: string | undefined;
    let recordId: string | undefined;

    beforeAll(async () => {
        const schema = await client.schemas.createSchema({ body: {
            typeName: recordType,
            displayName: 'Smoke Restore Record',
            indexMode: 'NONE',
            allowedSurfaces: ['record'],
            fields: [{ fieldId: 'stage', fieldType: 'string' }],
            capabilities: { auditHistory: true },
        } });
        schemaId = schema.id!;
    });

    afterAll(async () => {
        if (recordId) await tryCleanup('delete record', () => client.records.deleteRecord({ id: recordId! }));
        if (schemaId) await tryCleanup('delete schema', () => client.schemas.deleteSchema({ id: schemaId! }));
    });

    test('an update is undone, and the record keeps its id', async () => {
        const created = await client.records.createRecord({ body: {
            typeName: recordType, schemaId, payload: { stage: 'reviewed' },
        } });
        recordId = created.id!;
        await client.records.patchRecord({ id: recordId, body: { payload: { stage: 'closed by mistake' } } });

        // Version rows are written shortly after the update returns, so wait for the update's row.
        const updates = async (): Promise<Vectros.ModelDataVersionResponse[]> =>
            ((await client.records.getRecordVersions({ id: recordId! })).data ?? []).filter((v) => v.changeType === 'UPDATE');
        const mistake = await pollUntil('the version row of the update', async () => (await updates())[0], 60_000);

        const restored = await client.records.restoreRecordVersion({ id: recordId, body: { versionId: mistake.id } });
        expect(restored.record?.id).toBe(recordId);
        expect(restored.restoredFromVersion).toBe(mistake.id);

        const now = await client.records.getRecord({ id: recordId });
        expect((now.payload as { stage?: string }).stage).toBe('reviewed');

        // The restore is recorded like any other update.
        await pollUntil('the version row of the restore', async () => (await updates()).length === 2 || undefined, 60_000);
    }, 180_000);
});
