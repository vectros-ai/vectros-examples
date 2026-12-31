/**
 * billing-exact.spec.ts — exact per-operation billing.
 *
 * The other usage assertions are directional (>=) because counters accumulate across runs. This
 * spec pins exact AMOUNTS instead, using before/after deltas of `credits.usedMilli` as the
 * isolated counter. The exact amounts only hold while nothing else writes to the tenant between
 * two snapshots, so the counter moves only for THIS spec's operations. Run this spec on its own,
 * before or apart from any other spec that writes to the same tenant; concurrent writers inflate
 * the deltas.
 *
 * The probe is chosen so the only fees in play are exactly computable from the published
 * pricing schedule (vectros.ai/pricing):
 *   - schema indexMode NONE → no search-indexing charges, no async indexing activity
 *   - no ownership ids, no lookup fields, externalId set → exactly one billable index
 *   - payload well under the 2 KB inline base, no folder → no size surcharge
 *   → create fee = write base (20) + 1 index (1) = 21 milli-credits, and a delete bills the same
 *     write fee for the same record shape ("writes and deletes cost the same").
 *
 * Known benign skews (each self-identifies as a delta ≠ 21 and re-runs clean): periodic
 * storage billing landing mid-spec — vanishingly rare; and this spec's own getUsage() reads,
 * which are metered past the plan's free read allowance — unreachable at smoke volume.
 * usedMilli reads are eventually consistent; a read-after-write race is a rerunnable flake.
 *
 * The isolation above covers only a run that has the tenant to itself. It does not cover a second run, or another person's,
 * against the same tenant at the same time: their writes land on the same counter and inflate a
 * delta. So the record cell is STRICT by default: one attempt, and both the create and the delete
 * must read exactly 21, which is what a run sees when nothing else writes to the tenant.
 *
 * Set SMOKE_SHARED_TENANT=1 when other people are using the tenant. The cell then retries with a
 * fresh record, up to five times, and passes only when ONE attempt reads exactly 21 for BOTH the
 * create and the delete; the failure message prints every attempt. Extra traffic only ever adds to
 * a delta, and the counter's reads are eventually consistent, so a delta can also read low: that is
 * why a retry is needed at all. It is also why a pass is evidence and not proof: one operation can
 * read exact by luck, and a fee that is only intermittently wrong can still pass on a lucky attempt.
 * Run it strict, alone, when a failure or a suspicion of intermittent over-billing needs a clean
 * reading.
 */
import { client } from '../src/client';
import { uniqueTag, tryCleanup, sleep, pollUntil, expectReject } from '../src/helpers';

/** The two 503 answers an execution gives when it could not START, each naming when to try again. */
const NOT_STARTED_CODES = new Set(['EXECUTION_NOT_STARTED', 'EXECUTION_CONTAINER_BUSY']);
const NOT_STARTED_MAX_ATTEMPTS = 6;
const NOT_STARTED_MAX_WAIT_SECONDS = 10;

/**
 * Runs a script, retrying only a 503 that says the execution did not start and names a `retryAfterSeconds`:
 * the server was still finishing an earlier script, or the request had no time left to run it, which a busy
 * environment makes more likely. Such an execution never ran, so it is neither counted nor charged, and a
 * retry keeps the counts below exact. Every other error, and a 503 without a retry time, fails the test at
 * once. (A 429 for the account's concurrency limit is retried by the client's own fetch layer.)
 */
async function executeScriptHonouringRetryAfter(request: Parameters<typeof client.scripts.executeScript>[0]) {
    for (let attempt = 1; ; attempt++) {
        try {
            return await client.scripts.executeScript(request);
        } catch (err) {
            const e = err as { statusCode?: number; body?: { errorCode?: string; retryAfterSeconds?: unknown } };
            const retryAfter = e.body?.retryAfterSeconds;
            const retryable = e.statusCode === 503
                && NOT_STARTED_CODES.has(e.body?.errorCode ?? '')
                && typeof retryAfter === 'number' && retryAfter >= 0;
            if (!retryable || attempt >= NOT_STARTED_MAX_ATTEMPTS) throw err;
            console.log(`execution did not start (${e.body?.errorCode}); retrying in ${retryAfter} s (attempt ${attempt + 1} of ${NOT_STARTED_MAX_ATTEMPTS})`);
            await sleep(Math.min(retryAfter as number, NOT_STARTED_MAX_WAIT_SECONDS) * 1000);
        }
    }
}

const usedMilli = async (): Promise<number> => {
    const u = (await client.auth.getUsage()) as unknown as { credits: { usedMilli: number } };
    return u.credits.usedMilli;
};

describe('exact per-operation billing', () => {
    let schemaId: string;
    let recordType: string;

    beforeAll(async () => {
        recordType = `smoke_billing_${uniqueTag()}`;
        const schema = await client.schemas.createSchema({ body: {
            typeName: recordType,
            displayName: 'Exact Billing Probe',
            indexMode: 'NONE',
            allowedSurfaces: ['record'],
            fields: [{ fieldId: 'note', fieldType: 'string', required: false, searchable: false }],
        } });
        schemaId = schema.id!;
    });

    afterAll(async () => {
        await tryCleanup('delete schema', () => client.schemas.deleteSchema({ id: schemaId }));
    });

    test('record create and delete each charge exactly base(20) + one index(1) = 21 milli-credits', async () => {
        // Strict unless SMOKE_SHARED_TENANT=1 (see the header): one attempt, create and delete both exactly 21.
        // With the opt-in, retry with a fresh record and accept an attempt only when ITS create and ITS
        // delete both read 21; deltas from different attempts are never mixed.
        // A record write is 20 milli-credits (20 credits per 1,000 writes), plus 1 for its one index.
        const EXPECTED_MILLI = 20 + 1;
        const SHARED_TENANT = process.env.SMOKE_SHARED_TENANT === '1';
        const ATTEMPTS = SHARED_TENANT ? 5 : 1;
        const attempts: Array<{ create: number; delete: number }> = [];

        for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
            let rec: { id?: string } | undefined;
            let deleted = false;
            try {
                const before = await usedMilli();
                rec = await client.records.createRecord({ body: {
                    typeName: recordType,
                    schemaId,
                    externalId: uniqueTag(),
                    payload: { note: 'exact-billing probe' },
                } });
                const create = (await usedMilli()) - before;

                // Deletes bill the same write fee as the write that created the record.
                const beforeDelete = await usedMilli();
                await client.records.deleteRecord({ id: rec.id! });
                deleted = true;
                attempts.push({ create, delete: (await usedMilli()) - beforeDelete });
            } finally {
                // A failure part-way must not leave the probe record behind for the schema delete to trip on.
                if (rec && !deleted) await tryCleanup('probe record', () => client.records.deleteRecord({ id: rec!.id! }));
            }

            const last = attempts[attempts.length - 1];
            if (last.create === EXPECTED_MILLI && last.delete === EXPECTED_MILLI) break;
        }

        if (!attempts.some((a) => a.create === EXPECTED_MILLI && a.delete === EXPECTED_MILLI)) {
            throw new Error(
                `no attempt read exactly ${EXPECTED_MILLI} milli-credits for BOTH the create and the delete: ${JSON.stringify(attempts)}` +
                (SHARED_TENANT ? '' : ' (strict mode; set SMOKE_SHARED_TENANT=1 if other sessions are using this tenant)'),
            );
        }
    });
});

// ---------------------------------------------------------------------------
// Script execution time — a customer-visible CHARGE.
//
// Like the record fees above, the reconciliation claim is a DELTA claim, and a
// delta is only meaningful while nothing else is writing to the tenant.
//
// Why delta and not an absolute sum. The per-category breakdown does not add up
// exactly to `credits.used`: storage is an estimate, and on a long-lived tenant there
// can be a further gap, which is not a defect: `used` is a single accumulator of
// what was actually charged, while the breakdown is reconstructed per category from
// today's stat keys, so charges booked before a category existed sit in `used` with
// nothing to itemise them.
// The result can be a standing gap that does not move, while every new charge
// lands in BOTH. An absolute-sum assertion would therefore fail forever on such a
// tenant and would say nothing about the property that matters
// — which is that a NEW charge is itemized as well as counted.
// ---------------------------------------------------------------------------

// Milli-credits of tolerance on the `working <= bare` comparison below. Other executions on a
// shared tenant move the same counter by a few milli-credits, so the comparison allows 5. The
// tolerance also bounds what the check can see: a regression smaller than this would pass.
const EXECUTION_NOISE_MILLI = 5;
const EXECUTIONS = 3;

/** The whole usage report, not just the credit total. */
const usageReport = async (): Promise<any> => (await client.auth.getUsage()) as any;

/**
 * The breakdown lines that are ESTIMATES, not charges: `storageEstimateMilli` is the month's storage
 * estimate, recomputed from current storage on every read, and is not part of `credits.usedMilli`. It moves
 * whenever storage does (a script created here, an earlier delete settling), so it is left out of the sum.
 */
const ESTIMATE_LINES = new Set(['storageEstimateMilli']);

/** Sum of every exact `*Milli` line in the credit breakdown that is a charge (the estimates above excluded). */
const breakdownMilli = (u: any): number =>
    Object.keys(u.credits.breakdown)
        .filter((k) => /Milli$/.test(k) && !ESTIMATE_LINES.has(k))
        .reduce((sum, k) => sum + (u.credits.breakdown[k] ?? 0), 0);

describe('script execution time is charged, and itemized as well as counted', () => {
    const scriptName = `smoke_exec_charge_${uniqueTag().replace(/-/g, '_')}`;
    const scriptIds: string[] = [];

    let workType: string;
    const workSchemaIds: string[] = [];

    beforeAll(async () => {
        // A script that makes NO host calls at all, so the only thing it can be charged for is its
        // own execution time. Anything it read or wrote would add its own fees to the delta and blur
        // the charge under test.
        const pushed = await client.scripts.createScript({
            name: scriptName,
            source: '({ ok: input.params.tag });',
        });
        scriptIds.push(pushed.id!);

        // …and a type for the comparison cell, whose whole point is a script that DOES billable work.
        workType = `smoke_incl_${uniqueTag().replace(/-/g, '_')}`;
        const schema = await client.schemas.createSchema({ body: {
            typeName: workType,
            displayName: 'Included-Time Probe',
            indexMode: 'NONE',
            allowedSurfaces: ['record'],
            fields: [{ fieldId: 'note', fieldType: 'string' }],
        } });
        workSchemaIds.push(schema.id!);
    });

    afterAll(async () => {
        for (const id of scriptIds) {
            await tryCleanup(`delete script ${id}`, () => client.scripts.deleteScript({ id }));
        }
        // Records the comparison cell wrote must go before their schema will delete.
        const page: any = await client.records.listRecords({ type: workType, limit: 100 }).catch(() => ({}));
        for (const r of (page.data ?? [])) {
            await tryCleanup(`delete record ${r.id}`, () => client.records.deleteRecord({ id: r.id }));
        }
        for (const id of workSchemaIds) {
            await tryCleanup(`delete schema ${id}`, () => client.schemas.deleteSchema({ id }));
        }
    });

    test('the execution section counts the executions and the charge reconciles with the total', async () => {
        const before = await usageReport();

        for (let i = 0; i < EXECUTIONS; i++) {
            await executeScriptHonouringRetryAfter({
                scriptRef: { name: scriptName, version: 'latest' },
                input: { tag: uniqueTag() },
            });
        }

        const after = await usageReport();

        // 1. The section tracks real executions — not a static block that happens to be present.
        expect(after.execution.executions - before.execution.executions).toBe(EXECUTIONS);
        expect(after.execution.totalMillis).toBeGreaterThan(before.execution.totalMillis);

        // 2. The published arithmetic, over these executions: each one's billable time is its span less
        //    the time its own billable operations earned, never below zero. This script makes no host
        //    calls, so it earns nothing and its whole span is billable. Asserted on the change rather
        //    than on the period's totals: an older period can also hold executions
        //    priced with a 200 ms baseline, and one that covered its span sums as zero.
        expect(after.execution.includedMillis - before.execution.includedMillis).toBe(0);
        expect(after.execution.billableMillis - before.execution.billableMillis)
            .toBe(after.execution.totalMillis - before.execution.totalMillis);

        // 2b. The flat per-execution fee: 10 milli-credits for each of these executions, counted once each.
        expect(after.execution.chargedExecutions - before.execution.chargedExecutions).toBe(EXECUTIONS);
        expect(after.execution.feeCreditsMilli - before.execution.feeCreditsMilli).toBe(10 * EXECUTIONS);

        // 3. The rate: 1 credit per 100 seconds, i.e. 1 milli-credit per 100 ms of billable time.
        //    Asserted as a BOUND rather than an equality, and the reason is in the charge mechanism
        //    rather than in test convenience: the charge is accumulated per execution as a difference
        //    of two floors against a running period total, so sub-milli-credit remainders carry
        //    forward instead of rounding away, and the sum telescopes to exactly this floor — while
        //    nothing else is executing. This tenant is shared, and a concurrent execution reading the
        //    same running total shifts the result by a milli-credit. The bound still fails loudly on
        //    a wrong RATE, which is what this cell is for.
        const atPublishedRate = Math.floor(after.execution.billableMillis / 100);
        expect(Math.abs(after.execution.creditsMilli - atPublishedRate)).toBeLessThanOrEqual(2);
        // (Over the whole period, which is why the baseline does not matter here:
        // `billableMillis` is the recorded billable time, whatever rule computed it.)

        // 4. The charge is ITEMISED, not merely counted. This is the reconciliation claim, and the
        //    reason it is the assertion worth having: the charge lands in the credit total whether or
        //    not anything breaks it out, so a missing breakdown line is invisible from `used` alone —
        //    a metered surface absent from the invoice while the headline keeps counting it.
        expect(after.credits.usedMilli - before.credits.usedMilli)
            .toBe(breakdownMilli(after) - breakdownMilli(before));

        // 5. …and it is itemized under its OWN line, agreeing with the execution section: the time
        //    charge plus the per-execution fee.
        expect(after.credits.breakdown.scriptExecutionMilli - before.credits.breakdown.scriptExecutionMilli)
            .toBe((after.execution.creditsMilli - before.execution.creditsMilli)
                + (after.execution.feeCreditsMilli - before.execution.feeCreditsMilli));
    });

    test('a record check in a script is charged 10 milli-credits, also when the run fails', async () => {
        // Stands before the cell below on purpose: a write inside a script is charged about a second after the run, on this same line.
        // The script writes nothing, so its one `records.check` is all that the records line can count. The record is far below the
        // 4 KB above which a check costs more.
        const guard = await client.records.createRecord({ body: { typeName: workType, payload: { note: 'ready' } } });
        const name = `smoke_check_fee_${uniqueTag().replace(/-/g, '_')}`;
        const pushed = await client.scripts.createScript({ name, source:
            `vectros.records.check('${guard.id}', { where: { note: { eq: input.params.expected } } });\n({ ok: true });` });
        scriptIds.push(pushed.id!);

        const chargeFor = async (label: string, expected: string, run: (r: Promise<unknown>) => Promise<unknown>): Promise<number> => {
            const before = (await usageReport()).credits.breakdown.recordsMilli;
            await run(executeScriptHonouringRetryAfter({ scriptRef: { name, version: 'latest' }, input: { expected } }));
            // usage counters update about a second after the run that incurred them
            return pollUntil(`the check of ${label} to be counted`, async () => {
                const moved = (await usageReport()).credits.breakdown.recordsMilli - before;
                return moved > 0 ? moved : undefined;
            }, 60_000, 2_000);
        };

        expect(await chargeFor('a run that succeeds', 'ready', (r) => r)).toBe(10);
        expect(await chargeFor('a run whose condition does not hold', 'claimed', (r) => expectReject(r, 409))).toBe(10);
    }, 180_000);

    test('a script that DOES billable work is charged LESS execution time than one that does none', async () => {
        // The pricing model's headline promise, and the only form of it that is falsifiable: each
        // billable operation carries included execution time, so a script that writes a record earns
        // 350 ms of cover while a script that makes no host calls at all earns nothing and pays for
        // its whole span.
        //
        // Asserted as a COMPARISON rather than as a tolerance on one number. A tolerance is a guess
        // about wall-clock; this is the actual claim, it points the way a naive implementation would
        // get wrong (more work costing more), and no implementation that ignores `includedMillis`
        // can satisfy it.
        const chargeFor = async (source: string): Promise<number> => {
            const name = `smoke_incl_${uniqueTag().replace(/-/g, '_')}`;
            const pushed = await client.scripts.createScript({ name, source });
            scriptIds.push(pushed.id!);
            const before = await usageReport();
            await executeScriptHonouringRetryAfter({
                scriptRef: { name, version: 'latest' },
                input: { tag: uniqueTag() },
            });
            const after = await usageReport();
            return after.credits.breakdown.scriptExecutionMilli
                - before.credits.breakdown.scriptExecutionMilli;
        };

        // No host calls: earns no included time.
        const bare = await chargeFor('({ ok: input.params.tag });');

        // One billable write: earns the simple-write allowance, which covers a prompt return.
        const working = await chargeFor(
            `vectros.records.create({ typeName: '${workType}', payload: { note: input.params.tag } });`,
        );

        // More work, less execution-time charge -- with a tolerance for the same reason the sibling
        // assertion above carries one: this value is a floor against a shared, per-tenant running
        // total that every concurrent execution on the account also increments, so another script
        // can shift either side by a few milli-credits even though nothing about this run's own
        // billable time changed. The comparison still fails on what it
        // exists to catch: an implementation charging noticeably MORE for more work.
        expect(working).toBeLessThanOrEqual(bare + EXECUTION_NOISE_MILLI);
    }, 150_000);
});

// ---------------------------------------------------------------------------
// POST-shaped reads meter identically to their GET equivalents.
//
// A handful of read endpoints happen to arrive as POST (a body-based lookup, a batch-get, a
// full-text/semantic search) rather than GET. A read meter keyed purely on HTTP verb would accrue
// NOTHING at all for these — not a smaller charge, no charge — no matter what the request
// actually read. They take the same metered-read path as their GET equivalent, moving the
// same account-level read-call counter (`reads.calls.used`) a GET does. `/v1/search` has no
// GET form at all, so it would otherwise be an entirely unmetered surface.
//
// Asserted as a NONZERO delta rather than an exact one, and deliberately so: this spec's own
// getUsage() calls are themselves GETs, so each one nudges the very counter under test — the same
// self-measurement effect the top-of-file comment already notes for `credits.usedMilli`. "Moves
// at all" is the falsifiable claim here; the exact increment isn't.
// ---------------------------------------------------------------------------

describe('POST-shaped reads meter the same read counter as their GET equivalent', () => {
    let schemaId: string;
    let recordType: string;
    let recordId: string;

    beforeAll(async () => {
        recordType = `smoke_postread_${uniqueTag()}`;
        const schema = await client.schemas.createSchema({ body: {
            typeName: recordType,
            displayName: 'POST-Shaped Read Probe',
            indexMode: 'NONE',
            allowedSurfaces: ['record'],
            fields: [{ fieldId: 'tag', fieldType: 'string', required: false }],
            lookupFields: [{ fieldName: 'tag', unique: false }],
        } });
        schemaId = schema.id!;
        const rec = await client.records.createRecord({ body: {
            typeName: recordType,
            schemaId,
            payload: { tag: 'post-read-probe' },
        } });
        recordId = rec.id!;
    });

    afterAll(async () => {
        await tryCleanup('delete record', () => client.records.deleteRecord({ id: recordId }));
        await tryCleanup('delete schema', () => client.schemas.deleteSchema({ id: schemaId }));
    });

    test('POST /v1/records/lookup (lookupRecordsByBody) meters a read', async () => {
        const before = await usageReport();
        await client.records.lookupRecordsByBody({ type: recordType, field: 'tag', value: 'post-read-probe' });
        const after = await usageReport();
        expect(after.reads.calls.used - before.reads.calls.used).toBeGreaterThan(0);
    });

    test('POST /v1/records/batch-get meters a read', async () => {
        const before = await usageReport();
        await client.records.batchGetRecords({ ids: [recordId] });
        const after = await usageReport();
        expect(after.reads.calls.used - before.reads.calls.used).toBeGreaterThan(0);
    });

    test('POST /v1/search meters a read — this surface has no GET form at all', async () => {
        const before = await usageReport();
        await client.search.content({ query: uniqueTag(), mode: 'TEXT', limit: 1 });
        const after = await usageReport();
        expect(after.reads.calls.used - before.reads.calls.used).toBeGreaterThan(0);
    });

    test('POST /v1/documents/lookup (lookupDocumentsByBody) meters a read', async () => {
        // externalId needs no schema declaration -- the cheapest fixture for this probe.
        const extId = uniqueTag();
        const doc = await client.documents.ingestDocument({ confirmUntyped: true, body: {
            title: 'POST-shaped read probe', text: 'n/a', indexMode: 'NONE', externalId: extId,
        } });
        try {
            const before = await usageReport();
            await client.documents.lookupDocumentsByBody({ type: 'document', field: 'externalId', value: extId });
            const after = await usageReport();
            expect(after.reads.calls.used - before.reads.calls.used).toBeGreaterThan(0);
        } finally {
            await tryCleanup('post-read probe document', () => client.documents.deleteDocument({ id: doc.id! }));
        }
    });

    // Not covered here: POST /v1/users/lookup and POST /v1/entities/{namespace}/lookup, the
    // remaining two of the six POST-shaped read routes that meter reads. Both route through the same
    // schema-declared-lookup-field mechanism as the two record/document probes above. A fixture for
    // either (a user- or entity-surfaced schema with a bound lookup field) is more setup than this
    // file has.
});

// ---------------------------------------------------------------------------
// The reserved batch-lookup stub takes the free-allowance read path too, not the
// write-credit-ceiling one.
//
// The full behavior of these routes — a caller over its monthly credit
// ceiling but within its free read allowance succeeds rather than getting a 402 — needs an
// over-ceiling tenant to observe directly, and that isn't something a smoke run against a shared
// tenant can construct without draining its real credit balance (see
// negative-paths.spec.ts's note on the equivalent 402 case for prepaid inference balance — the
// same non-destructive-tenant constraint applies here). What IS cheap to check, with no credits
// involved at all: the reserved stub still answers with its documented 501, not a 402/403 a
// caller on the write path would hit before ever reaching the stub.
// ---------------------------------------------------------------------------

describe('POST /v1/records/lookup/batch — reserved stub takes the read path, not the write-credit path', () => {
    test('returns its documented 501, not a write-path 402/403', async () => {
        await expect(client.records.batchLookupRecords({
            requests: [{ ref: 'r1', type: 'smoke_nonexistent_type', field: 'tag', value: 'x' }],
        })).rejects.toMatchObject({ statusCode: 501 });
    });
});
