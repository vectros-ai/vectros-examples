/**
 * scripts-execute-time-limit.spec.ts — the wall-clock limit of `POST /v1/scripts/execute`, measured
 * through the deployed route.
 *
 * A script has up to 25 seconds. One that keeps working for about 23.5 s answers 200 with its result; one
 * that would keep working for 26 s is stopped at the limit and answers 504 with `errorCode`
 * `TIMEOUT`, before the gateway's own 29 s limit, so the caller can tell the two apart.
 *
 * The script spends its time in a few CPU-heavy statements (serializing a large array) rather than a
 * tight loop: a tight loop reaches the statement limit in a couple of seconds and would answer
 * `RESOURCE_LIMIT_EXCEEDED` instead of exercising the clock. A quick run first warms the function.
 *
 * Times are the server's own (`execution.durationMs`), not the client's, which also count the network.
 * A script has up to 25 s; a case that sees a run end early retries it once.
 *
 * Precondition: the deployment uses the 25 s default (no stored override of the limit).
 *
 * In the slow lane: each case holds one of the tenant's concurrent-execution slots for most of a
 * minute.
 */
import { rateLimitAwareFetch } from '../src/rateLimitFetch';
import { uniqueTag, tryCleanup } from '../src/helpers';

function baseUrl(): string {
    const u = process.env.VECTROS_API_BASE_URL;
    if (!u) throw new Error('VECTROS_API_BASE_URL required');
    return u.replace(/\/+$/, '');
}

function apiKey(): string {
    const k = process.env.VECTROS_API_KEY;
    if (!k) throw new Error('VECTROS_API_KEY required');
    return k;
}

async function rawJson(method: string, path: string, body: unknown): Promise<{ status: number; json: any }> {
    const resp = await rateLimitAwareFetch(`${baseUrl()}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey()}` },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await resp.text();
    let json: any = null;
    try {
        json = text ? JSON.parse(text) : null;
    } catch {
        json = { raw: text };   // a gateway timeout may answer with a body that is not JSON
    }
    return { status: resp.status, json };
}

// Works until `input.params.ms` milliseconds have passed, a few statements at a time, and returns
// how long it worked.
const WORK_FOR = `
var started = Date.now();
var numbers = [];
for (var i = 0; i < 20000; i++) numbers.push(i);
var rounds = 0;
while (Date.now() - started < input.params.ms) {
  JSON.stringify(numbers);
  rounds++;
}
({ workedMs: Date.now() - started, rounds: rounds });
`;

describe('POST /v1/scripts/execute — the 25 second limit', () => {
    const scriptName = 'smoke-time-limit-' + uniqueTag();
    let scriptId: string | undefined;

    beforeAll(async () => {
        const { status, json } = await rawJson('POST', '/v1/scripts', { name: scriptName, source: WORK_FOR });
        if (status !== 201) throw new Error(`script push failed: ${status} ${JSON.stringify(json)}`);
        scriptId = json.id;
        // a quick first run, so the timed runs below start on a ready function
        const warm = await rawJson('POST', '/v1/scripts/execute',
            { scriptRef: { name: scriptName, version: 'latest' }, input: { ms: 10 } });
        expect(warm.status).toBe(200);
    }, 90_000);

    afterAll(async () => {
        if (scriptId) await tryCleanup(`delete script ${scriptId}`, () => rawJson('DELETE', `/v1/scripts/${scriptId}`, undefined));
    });

    // A run that ended before its 25 s.
    function endedEarly(r: { status: number; json: any }): boolean {
        return r.status === 504 && r.json?.errorCode === 'TIMEOUT' && r.json?.execution?.durationMs < 25_000;
    }

    async function workFor(ms: number): Promise<{ status: number; json: any }> {
        const run = () => rawJson('POST', '/v1/scripts/execute', { scriptRef: { name: scriptName, version: 'latest' }, input: { ms } });
        const first = await run();
        return endedEarly(first) ? run() : first;
    }

    test('a script that works for about 23.5 seconds finishes and answers 200', async () => {
        const { status, json } = await workFor(23_500);
        expect(status).toBe(200);
        expect(json.result.workedMs).toBeGreaterThanOrEqual(23_500);
        expect(json.execution.durationMs).toBeLessThan(25_000);
    }, 150_000);

    test('a script that would work for 26 seconds is stopped at the limit: 504 TIMEOUT, before the gateway answers', async () => {
        const { status, json } = await workFor(26_000);
        expect(status).toBe(504);
        // a 504 without this errorCode is the gateway's own timeout, which this limit exists to prevent
        expect(json && json.errorCode).toBe('TIMEOUT');
        expect(json.execution.durationMs).toBeGreaterThanOrEqual(25_000);
        expect(json.execution.durationMs).toBeLessThan(29_000);
    }, 150_000);
});
