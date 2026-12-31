/**
 * connection-failures.unit.spec.ts: how a long poll treats a lost connection and a wrong answer. Offline: no API, no key.
 */
import { ridingOutConnectionFailures } from '../src/connectionFailures';

const lost = () => new TypeError('fetch failed');
const refused = (statusCode: number) => Object.assign(new Error('refused'), { statusCode });

/** A read that gives these outcomes in turn: an error is thrown, anything else is answered. */
function reads(...outcomes: (Error | string)[]) {
    return ridingOutConnectionFailures(async () => {
        const next = outcomes.shift();
        if (next instanceof Error) throw next;
        return next;
    });
}

describe('ridingOutConnectionFailures', () => {
    test('five lost connections in a row are ridden out, and the answer after them is returned', async () => {
        const read = reads(lost(), lost(), lost(), lost(), lost(), 'completed');
        for (let i = 0; i < 5; i++) expect(await read()).toBeUndefined();
        expect(await read()).toBe('completed');
    });

    test('the sixth in a row is thrown', async () => {
        const read = reads(lost(), lost(), lost(), lost(), lost(), lost());
        for (let i = 0; i < 5; i++) await read();
        await expect(read()).rejects.toThrow('fetch failed');
    });

    test('an answer in between starts the count again', async () => {
        const read = reads(lost(), lost(), lost(), lost(), lost(), 'processing', lost(), 'completed');
        for (let i = 0; i < 5; i++) await read();
        expect(await read()).toBe('processing');
        expect(await read()).toBeUndefined();
        expect(await read()).toBe('completed');
    });

    test.each([400, 403, 404, 500, 503])('an answer with status %i is thrown at once', async (status) => {
        await expect(reads(refused(status))()).rejects.toMatchObject({ statusCode: status });
    });
});
