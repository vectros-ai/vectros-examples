/**
 * records-aggregate.spec.ts covers `POST /v1/records/aggregate`: a count, and sums, minimums, maximums, means and a
 * grouped count, computed on the server over the records a lookup or a list would return, instead of paging them
 * all to the client.
 *
 * Things about this endpoint that are not guessable from the signature alone, so this spec shows them concretely:
 *
 *   1. The count is the records you can READ, exactly the ones paging the equivalent lookup returns, so the two
 *      agree record for record.
 *   2. The answer is exact or a stated lower bound, never an estimate. A call that reaches its limit returns
 *      `complete: false`, names the limit in `stoppedBy` and hands back a `nextCursor`; passing that cursor back as
 *      `startFrom`, with the rest of the request unchanged, continues the same aggregate, and the pieces add up to
 *      the exact total.
 *   3. Sums are decimal strings, so they are exact: add them as decimals, never as binary floating point.
 *   4. A cursor belongs to the selection it was minted for: reusing it with a different match is refused.
 *   5. A sensitive field can never be aggregated or grouped by.
 */
import type { Vectros } from '@vectros-ai/sdk';
import { client } from '../src/client';
import { uniqueTag, pollUntil, tryCleanup, drainCursor, expectReject } from '../src/helpers';

describe('records aggregate (POST /v1/records/aggregate)', () => {
    let recordType: string;
    let schemaId: string;
    const ids: string[] = [];
    // Three open invoices and two closed ones. The amounts are chosen so that adding them in binary floating
    // point would not give the exact decimal total.
    const invoices: Array<{ status: string; amount: number }> = [
        { status: 'open', amount: 10.1 },
        { status: 'open', amount: 20.2 },
        { status: 'closed', amount: 30.25 },
        { status: 'open', amount: 40 },
        { status: 'closed', amount: 5.3 },
    ];

    beforeAll(async () => {
        recordType = `smoke_invoice_${uniqueTag()}`;
        const schema = await client.schemas.createSchema({ body: {
            typeName: recordType,
            displayName: 'Smoke Test Invoice (aggregate)',
            indexMode: 'NONE',
            allowedSurfaces: ['record'],
            fields: [
                { fieldId: 'status', fieldType: 'string', required: true },
                // `filterable` keeps the field inline on every record, which is what makes it aggregatable.
                { fieldId: 'amount', fieldType: 'number', required: true, filterable: true },
                { fieldId: 'taxId', fieldType: 'string', sensitive: true },
            ],
            lookupFields: [{ fieldName: 'status' }],
        } });
        schemaId = schema.id!;

        for (const [i, inv] of invoices.entries()) {
            const r = await client.records.createRecord({ body: {
                typeName: recordType,
                schemaId,
                payload: { status: inv.status, amount: inv.amount, taxId: `00-000000${i}` },
            } });
            ids.push(r.id!);
        }
        // The type's listing and the `status` lookup are read from indexes that are updated a moment after a write, so a
        // count taken straight after the creates can be short. Wait until both the whole type and the lookup show every
        // record, twice in a row, before asserting any exact count.
        const openCount = invoices.filter((inv) => inv.status === 'open').length;
        let stableReads = 0;
        await pollUntil('every invoice visible to the aggregate and to the lookup', async () => {
            const whole = await client.records.aggregateRecords({ type: recordType });
            const open = await drainCursor((startFrom) => client.records.lookupRecordsByBody({
                type: recordType, field: 'status', value: 'open', limit: 100, startFrom,
            }));
            stableReads = whole.complete && whole.count === invoices.length && open.length === openCount ? stableReads + 1 : 0;
            return stableReads >= 2 ? true : undefined;
        });
    });

    afterAll(async () => {
        for (const id of ids) await tryCleanup(`delete record ${id}`, () => client.records.deleteRecord({ id }));
        await tryCleanup('delete schema', () => client.schemas.deleteSchema({ id: schemaId }));
    });

    test('a count over the whole type is every record created, and complete', async () => {
        const res = await client.records.aggregateRecords({ type: recordType });
        expect(res.count).toBe(invoices.length);
        expect(res.complete).toBe(true);
        expect(res.stoppedBy).toBeNull();
        expect(res.nextCursor).toBeNull();
    });

    test('a count over a lookup match equals the records paging that lookup returns', async () => {
        const paged = await drainCursor((startFrom) => client.records.lookupRecordsByBody({
            type: recordType, field: 'status', value: 'open', limit: 100, startFrom,
        }));
        const res = await client.records.aggregateRecords({ type: recordType, match: { field: 'status', value: 'open' } });
        expect(res.complete).toBe(true);
        expect(res.count).toBe(paged.length);
        expect(res.count).toBe(invoices.filter((inv) => inv.status === 'open').length);
    });

    test('sum, min, max, avg and a grouped count are exact', async () => {
        const res = await client.records.aggregateRecords({
            type: recordType,
            metrics: [
                { op: 'sum', field: 'amount' },
                { op: 'min', field: 'amount' },
                { op: 'max', field: 'amount' },
                { op: 'avg', field: 'amount' },
            ],
            groupBy: 'status',
        });
        expect(res.complete).toBe(true);
        const amount = res.metrics!.amount!;
        // 10.1 + 20.2 + 30.25 + 40 + 5.3, added as decimals
        expect(Number(amount.sum)).toBe(105.85);
        expect(amount.sum).toBe('105.85');
        expect(amount.min).toBe('5.3');
        expect(amount.max).toBe('40');
        expect(amount.avg).toBe('21.17');
        expect(amount.valueCount).toBe(5);
        expect(amount.missing).toBe(0);
        expect(res.groups!.field).toBe('status');
        expect(res.groups!.values).toEqual([{ value: 'open', count: 3 }, { value: 'closed', count: 2 }]);
        expect(res.groups!.otherCount).toBe(0);
        expect(res.groups!.complete).toBe(true);
    });

    test('a call stopped by maxExamined is a lower bound, and continuing reaches the exact total', async () => {
        const first = await client.records.aggregateRecords({ type: recordType, maxExamined: 2 });
        expect(first.complete).toBe(false);
        expect(first.stoppedBy).toBe('rows');
        expect(first.count).toBe(2);
        expect(first.nextCursor).toBeTruthy();

        let total = first.count!;
        let cursor = first.nextCursor;
        for (let guard = 0; cursor && guard < 10; guard++) {
            const next: Vectros.RecordAggregateResponse = await client.records.aggregateRecords({ type: recordType, maxExamined: 2, startFrom: cursor });
            total += next.count!;
            cursor = next.complete ? null : next.nextCursor;
        }
        expect(cursor).toBeNull();
        expect(total).toBe(invoices.length);
    });

    test('a cursor reused with a different match is refused', async () => {
        const first = await client.records.aggregateRecords({ type: recordType, maxExamined: 1 });
        expect(first.nextCursor).toBeTruthy();
        await expectReject(client.records.aggregateRecords({
            type: recordType, match: { field: 'status', value: 'open' }, startFrom: first.nextCursor!,
        }), 400);
    });

    test('grouping by a sensitive field is refused', async () => {
        await expectReject(client.records.aggregateRecords({ type: recordType, groupBy: 'taxId' }), 400);
    });
});
