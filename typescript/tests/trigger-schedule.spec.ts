/**
 * trigger-schedule.spec.ts — a trigger rule that runs on a schedule.
 *
 * The first tests check what a schedule accepts, returns and refuses. The last one waits for a real run, which can be up to five
 * minutes away.
 */
import { client } from '../src/client';
import { uniqueTag, tryCleanup, pollUntil, SKIP_SLOW, triggerRequest } from '../src/helpers';

const EVERY_FIVE_MINUTES = '*/5 * * * *';
/** Up to five minutes to the next scheduled time, plus the start of the run. */
const FIRST_RUN_TIMEOUT_MS = 8 * 60_000;

describe('triggers: a rule with a schedule', () => {
    const tag = uniqueTag().replace(/-/g, '_');
    const scriptName = `smoke_sched_${tag}`;
    let userId: string;
    let principalId: string;
    let scriptId: string;
    const triggerIds: string[] = [];

    const declare = (name: string, over: Record<string, unknown> = {}) => client.triggers.createTrigger(triggerRequest({ body: {
        name: `${name}_${tag}`,
        schedule: { cron: EVERY_FIVE_MINUTES, timezone: 'America/New_York' },
        scriptRef: { name: scriptName, version: '1' },
        scopes: [{ allowed_actions: ['folders:cr'] }],
        fields: [],
        principalId,
        ...over,
    } })) as Promise<any>;

    beforeAll(async () => {
        const user = await client.identity.createUser({ body: { externalId: `smoke-sched-${tag}`, type: 'SERVICE' } });
        userId = user.id!;
        principalId = `usr_${userId}`;
        await client.auth.createAccessProfile({
            contextId: 'default',
            body: { principalId, scopes: [{ allowed_actions: ['folders:cr'] }] },
        });
        const script = await client.scripts.createScript({
            name: scriptName,
            source: `vectros.folders.create({ name: 'sched-${tag}-' + input.event + '-' + input.scheduledTime });`,
        });
        scriptId = script.id!;
    }, 120_000);

    afterAll(async () => {
        for (const id of triggerIds) await tryCleanup(`delete trigger ${id}`, () => client.triggers.deleteTrigger({ id }));
        await tryCleanup('delete folders', async () => {
            for (const folder of await firedFolders()) await client.folders.deleteFolder({ id: folder.id });
        });
        await tryCleanup('delete script', () => client.scripts.deleteScript({ id: scriptId }));
        await tryCleanup('delete profile', () => client.auth.deleteAccessProfile({ contextId: 'default', principalId }));
        await tryCleanup('delete user', () => client.identity.deleteUser({ id: userId }));
    }, 120_000);

    async function firedFolders(): Promise<any[]> {
        const found: any[] = [];
        let startFrom: string | undefined;
        do {
            const page: any = await client.folders.listFolders({ limit: 100, ...(startFrom ? { startFrom } : {}) });
            found.push(...(page.data ?? []).filter((f: any) => (f.name ?? '').startsWith(`sched-${tag}-`)));
            startFrom = page.nextCursor;
        } while (startFrom);
        return found;
    }

    test('a paused rule shows no next run, and resuming shows one', async () => {
        const rule = await declare('paused', { paused: true });
        triggerIds.push(rule.id);
        expect(rule.schedule).toEqual({ cron: EVERY_FIVE_MINUTES, timezone: 'America/New_York' });
        expect(rule.paused).toBe(true);
        expect(rule.nextRunAt ?? null).toBeNull();
        expect(rule.firingSource ?? null).toBeNull();

        const resumed: any = await client.triggers.updateTrigger(triggerRequest({ id: rule.id, body: { paused: false } }));
        expect(resumed.paused).toBe(false);
        expect(Date.parse(resumed.nextRunAt)).toBeGreaterThan(Date.now() - 60_000);
        await client.triggers.updateTrigger(triggerRequest({ id: rule.id, body: { paused: true } }));
    });

    test.each([
        ['more often than every five minutes', { schedule: { cron: '* * * * *', timezone: 'UTC' } }, /5 minutes apart/],
        ['an offset as the time zone', { schedule: { cron: '0 8 * * *', timezone: '+05:00' } }, /is not supported/],
        ['both a schedule and a firing source', { firingSource: { schemaId: 'any', event: 'CREATE' } }, /exactly one of/],
        ['record fields on a rule with a schedule', { fields: ['title'] }, /empty list/],
        ['a rule without a principal', { principalId: undefined }, /principalId is required/],
    ])('refuses %s', async (_label, over, message) => {
        await expect(declare('refused', over)).rejects.toMatchObject({ statusCode: 400, body: { message: expect.stringMatching(message) } });
    });

    (SKIP_SLOW ? test.skip : test)('runs the script at its scheduled time', async () => {
        const rule = await declare('runs');
        triggerIds.push(rule.id);
        const expected = `sched-${tag}-SCHEDULE-`;
        const folder = await pollUntil('the scheduled run', async () =>
            (await firedFolders()).find((f) => f.name.startsWith(expected)), FIRST_RUN_TIMEOUT_MS, 10_000);
        const scheduledTime = Date.parse(folder.name.slice(expected.length));
        expect(scheduledTime).toBeGreaterThanOrEqual(Date.parse(rule.nextRunAt));
        expect(new Date(scheduledTime).getUTCMinutes() % 5).toBe(0);
        await client.triggers.updateTrigger(triggerRequest({ id: rule.id, body: { paused: true } }));
    }, FIRST_RUN_TIMEOUT_MS + 60_000);
});
