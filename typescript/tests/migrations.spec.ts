/**
 * migrations.spec.ts — a script migration walks a type's existing records.
 *
 * A migration (`/v1/migrations`) runs a stored script over every record a schema already has, a batch at a time, as a service user
 * and under a grant of its own. This spec covers what a caller relies on:
 *
 *   dry run    the script runs and is counted, and no record changes
 *   run        every record is changed once, and one the script cannot finish with is listed as a failure while the rest go on
 *   memory     one record that makes the script end its process is listed as a failure, and the rest go on (only with SMOKE_PROCESS_DEATH=true)
 *   again      `failuresOf` walks only the records an earlier migration listed
 *
 * It needs an SDK that has the `migrations` client.
 */
import { client as sdk } from '../src/client';
import { uniqueTag, tryCleanup, pollUntil, withRateLimitRetry, SKIP_SLOW } from '../src/helpers';

const client = sdk as any;   // the `migrations` client is newer than some SDK versions this suite runs with

describe('migrations: a script runs over the records a type already has', () => {
    const tag = uniqueTag().replace(/-/g, '_');
    const typeName = `smoke_migrated_${tag}`;
    const scriptName = `smoke_migrate_${tag}`;
    const NAMES = ['ada', 'bob', 'broken', 'dee', 'eve'];

    let serviceUserId: string;
    let principalId: string;
    let schemaId: string;
    const scriptIds: string[] = [];
    const recordIds: string[] = [];
    const migrationIds: string[] = [];

    beforeAll(async () => {
        const serviceUser = await client.identity.createUser({ body: { externalId: `smoke-migsvc-${tag}`, type: 'SERVICE' } });
        serviceUserId = serviceUser.id;
        principalId = `usr_${serviceUserId}`;
        await client.auth.createAccessProfile({
            contextId: 'default',
            body: { principalId, scopes: [{ allowed_actions: [`records:ru:${typeName}`] }] },
        });
        const schema = await client.schemas.createSchema({ body: {
            typeName,
            displayName: 'Smoke Migrated Type',
            indexMode: 'NONE',
            allowedSurfaces: ['record'],
            fields: [{ fieldId: 'name', fieldType: 'string' }],
        } });
        schemaId = schema.id;
        for (const name of NAMES) {
            const r = await client.records.createRecord({ body: { typeName, schemaId, payload: { name } } });
            recordIds.push(r.id);
        }
        await pushScript(`
            for (const r of input.records) {
              if (r.payload.name === 'broken') throw new Error('cannot migrate this one');
              vectros.records.update(r.id, { payload: { name: r.payload.name.toUpperCase() } });
            }`);
    }, 120_000);

    afterAll(async () => {
        for (const id of migrationIds) await tryCleanup(`stop migration ${id}`, () => client.migrations.stopMigration({ id }));
        for (const id of recordIds) await tryCleanup(`delete record ${id}`, () => client.records.deleteRecord({ id }));
        for (const id of scriptIds) await tryCleanup(`delete script ${id}`, () => client.scripts.deleteScript({ id }));
        await tryCleanup(`delete schema ${schemaId}`, () => client.schemas.deleteSchema({ id: schemaId }));
        await tryCleanup('delete service profile', () => client.auth.deleteAccessProfile({ contextId: 'default', principalId }));
        await tryCleanup('delete service user', () => client.identity.deleteUser({ id: serviceUserId }));
    }, 120_000);

    async function pushScript(source: string): Promise<void> {
        const pushed = await client.scripts.createScript({ name: scriptName, source });
        scriptIds.push(pushed.id);
    }

    const names = async () => {
        const out: string[] = [];
        for (const id of recordIds) out.push((await withRateLimitRetry<any>(() => client.records.getRecord({ id }))).payload.name);
        return out;
    };

    const start = (extra: object): Promise<any> => client.migrations.startMigration({
        schemaId,
        scriptRef: { name: scriptName, version: 'latest' },
        principalId,
        scopes: [{ allowed_actions: [`records:ru:${typeName}`] }],
        batchSize: 2,
        ...extra,
    });

    /** Starts a migration and waits until it has ended. */
    async function migrate(extra: object, timeoutMs = 240_000): Promise<any> {
        const started = await start(extra);
        expect(started.status).toBe('RUNNING');
        migrationIds.push(started.id);
        return pollUntil(`migration ${started.id} to end`, async () => {
            const m = await client.migrations.getMigration({ id: started.id });
            return m.status === 'RUNNING' ? undefined : m;
        }, timeoutMs);
    }

    (SKIP_SLOW ? it.skip : it)('a dry run counts and changes nothing; a run changes each record once and lists the one it could not', async () => {
        const key = { idempotencyKey: `smoke-mig-${tag}` };
        const dry = await migrate({ dryRun: true, ...key });
        expect(dry).toMatchObject({ status: 'COMPLETED', dryRun: true, changed: 4, failed: 1 });
        expect(await names()).toEqual(NAMES);

        const repeated = await start({ dryRun: true, ...key });
        expect(repeated.id).toBe(dry.id);   // the dry run has ended, and the repeat under its key starts no other

        const run = await migrate({});
        expect(run).toMatchObject({ status: 'COMPLETED', changed: 4, failed: 1, failures: { SCRIPT_ERROR: 1 } });
        expect(await names()).toEqual(['ADA', 'BOB', 'broken', 'DEE', 'EVE']);
        for (const [i, id] of recordIds.entries()) {
            const record = await client.records.getRecord({ id });
            expect(record.version).toBe(NAMES[i] === 'broken' ? 1 : 2);   // once each, though the batch with the failure ran again record by record
        }
        const failures = await client.migrations.listMigrationFailures({ id: run.id });
        expect(failures.data).toHaveLength(1);
        expect(failures.data[0]).toMatchObject({ recordId: recordIds[NAMES.indexOf('broken')], category: 'SCRIPT_ERROR' });
        expect(failures.data[0].detail).toContain('cannot migrate this one');

        await pushScript(`for (const r of input.records) vectros.records.update(r.id, { payload: { name: 'MENDED' } });`);
        const again = await migrate({ failuresOf: run.id });
        expect(again).toMatchObject({ status: 'COMPLETED', processed: 1, changed: 1, failed: 0 });
        expect(await names()).toEqual(['ADA', 'BOB', 'MENDED', 'DEE', 'EVE']);
    }, 900_000);

    // Takes about half an hour: the process ends twice, and the migration can pause for up to 15 minutes each time. Run it with SMOKE_PROCESS_DEATH=true.
    (process.env.SMOKE_PROCESS_DEATH === 'true' ? it : it.skip)('a record that ends the process is listed, and the rest go on', async () => {
        await pushScript(`
            for (const r of input.records) {
              const keep = [];
              while (r.id === '${recordIds[1]}') keep.push(new Array(1000000).fill(keep.length + 0.5));
            }`);
        const run = await migrate({ dryRun: true, batchSize: 1 }, 3_000_000);
        expect(run).toMatchObject({ status: 'COMPLETED', processed: 4, failed: 1, failures: { RESOURCE_LIMIT_EXCEEDED: 1 } });
        const failures = await client.migrations.listMigrationFailures({ id: run.id });
        expect(failures.data[0].recordId).toBe(recordIds[1]);
        expect(failures.data[0].detail).toContain('The process that ran your script ended');   // not the step limit, which has the same category
    }, 3_100_000);
});
