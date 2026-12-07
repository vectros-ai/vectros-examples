/**
 * concurrent-writes.spec.ts: many writes of one account at the same moment, none refused for contention.
 *
 * Every committed write is metered, and the usage it owes the account lands on rows the account's other writes share. This file
 * fires bursts at those rows from one account at once and checks that the platform queues them instead of refusing them:
 *
 *   - script commits: `VECTROS_SMOKE_CONCURRENT_COMMITS` (default 20) synchronous script executions start together, each
 *     committing a record. Every one commits (status 200). A refusal for a per-account limit (`429` with a rate or concurrency
 *     limit code) wrote nothing and is retried after a short wait; anything else, a conflict in particular, fails the test. The
 *     executions are then counted in `GET /v1/usage` within a minute.
 *   - run starts beside chat calls, against the account's own concurrent-run cap, which the spec measures first: runs are
 *     started one after another, each left running, until the first start refused for the cap; the N admitted before it are the
 *     cap (the spec makes up to 6 starts, so it measures a cap of 1 to 5; when all 6 start, the per-user cap is above 5, as on
 *     some plans, and the run part ends there with a warning, having checked nothing about it). Once they have ended, N + 2 runs (at most 5) and as
 *     many chat calls start together on the same prepaid balance. N start (all of them when N is 5) and never more than N are
 *     live at once; every other start is refused for the cap (`429 CONCURRENT_RUN_CAP` or `RUN_HOLD_CAP`) and nothing else; no
 *     start and no chat call is refused as busy (`429 BALANCE_BUSY`) or unavailable (`503 BALANCE_UNAVAILABLE`); each run that
 *     started ends with exactly one terminal event; and once they have ended a run starts again (the slots were returned).
 *     `VECTROS_SMOKE_RUN_CAP`, when set, is the cap the measurement must find.
 *     The measurement and the burst each show something only while the admitted runs are still producing output when every start
 *     has its answer (a run that has finished may already have freed its slot). When that is not so, the step is repeated (3
 *     tries at most), and the spec fails if none of them showed it. The judging is in `src/runBurst.ts`.
 *
 * The run part makes real, billed runs. Each run's cap is the platform's per-run budget floor
 * (`budget.maxInferenceCents` minimum, 10 cents today): the spec does not hard-code it, it learns it from the first agent create's
 * `400 BUDGET_TOO_LOW` refusal (`minimumCents`), so a raised floor cannot break it again. About a dozen runs start, or about
 * three dozen when steps are repeated, so the worst case is that many times the floor (about 3.60 USD at 10 cents); a real run
 * here costs far less. It needs agent runs switched on for the key's tenant, as `runs.spec.ts` does; in the shipped examples it
 * runs only with `VECTROS_SMOKE_RUNS=1`. The commit part is billed at the script execution rate. Every folder, script and agent
 * this file creates is deleted in `afterAll`.
 */
import { rateLimitAwareFetch } from '../src/rateLimitFetch';
import { sleep, tryCleanup, uniqueTag } from '../src/helpers';
import { isRunOutput, judgeBurst, type BurstStart, type BurstVerdict } from '../src/runBurst';

const COMMITS = Math.max(2, parseInt(process.env.VECTROS_SMOKE_CONCURRENT_COMMITS || '20', 10) || 20);
const RUN_CAP = process.env.VECTROS_SMOKE_RUN_CAP ? parseInt(process.env.VECTROS_SMOKE_RUN_CAP, 10) : undefined;
/** The most runs the spec starts at once: a start beyond what the run service streams at once may be throttled rather than refused for a cap. */
const RUN_HOST_STREAMS = 5;
const MODEL = process.env.VECTROS_SMOKE_AGENT_MODEL?.trim() || 'claude-haiku-5-5';
/** The per-run budget the agents are created with: the platform's floor, learned at the first create. The literal is only the
 *  starting guess, today's floor. */
let runCapCents = 10;
const STREAM_TIMEOUT_MS = 240_000;
/** Refusals that wrote nothing and say "slow down": the commit is retried after a short wait. */
const LIMIT_CODES = new Set(['RATE_LIMITED', 'TENANT_CONCURRENCY_LIMIT']);
/** Refusals of a run start that are a cap, not contention. */
const CAP_CODES = new Set(['CONCURRENT_RUN_CAP', 'RUN_HOLD_CAP']);

const OPT_IN_REQUIRED = (globalThis as Record<string, unknown>).VECTROS_SMOKE_RUNS_OPT_IN === true;
const RUNS_ENABLED = !OPT_IN_REQUIRED || process.env.VECTROS_SMOKE_RUNS === '1';

function baseUrl(): string {
    const u = process.env.VECTROS_API_BASE_URL;
    if (!u) throw new Error('VECTROS_API_BASE_URL required');
    return u.replace(/\/+$/, '');
}

function apiKey(): string {
    const k = process.env.VECTROS_RUN_SMOKE_API_KEY || process.env.VECTROS_API_KEY;
    if (!k) throw new Error('VECTROS_API_KEY (or VECTROS_RUN_SMOKE_API_KEY) required');
    return k;
}

type Json = Record<string, any>;
interface Reply { status: number; body: Json }

async function call(method: string, path: string, body?: Json, rateLimitAware: boolean = false): Promise<Reply> {
    const f = rateLimitAware ? rateLimitAwareFetch : fetch;
    const resp = await f(`${baseUrl()}${path}`, {
        method,
        headers: { Authorization: `Bearer ${apiKey()}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
    });
    const text = await resp.text();
    let parsed: Json = {};
    try { parsed = text ? JSON.parse(text) : {}; } catch { parsed = { raw: text }; }
    return { status: resp.status, body: parsed };
}

/** One script execution, retried (up to 6 times, 1-3 s apart) only while it is refused for a per-account limit. */
async function commitOnce(scriptName: string, name: string): Promise<Reply> {
    let r: Reply = { status: 0, body: {} };
    for (let attempt = 0; attempt < 6; attempt++) {
        r = await call('POST', '/v1/scripts/execute', { scriptRef: { name: scriptName, version: 'latest' }, input: { name } });
        if (!(r.status === 429 && LIMIT_CODES.has(r.body.errorCode))) return r;
        await sleep(1000 + Math.floor(Math.random() * 2000));
    }
    return r;
}

/** `liveUntil` is the arrival of the run's last output event (the start's answer when there was none). */
interface Ended { events: Json[]; liveUntil: number }
interface Started { status: number; refusal: Json | null; answeredAt: number; ended: Promise<Ended> }

/** Starts a run; once it is admitted (status 200) its event stream is read to the end in the background ({@code ended}). */
async function startRun(agentId: string, key: string): Promise<Started> {
    const resp = await fetch(`${baseUrl()}/v1/runs`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey()}`, 'Content-Type': 'application/json', 'Idempotency-Key': key },
        // no budget here: the run takes the agent's, which already passed the platform's floor at create time
        body: JSON.stringify({ agentId, input: { text: RUN_PROMPT }, readOnly: true }),
        signal: AbortSignal.timeout(STREAM_TIMEOUT_MS),
    });
    const answeredAt = Date.now();
    if (resp.status !== 200) {
        const text = await resp.text();
        let refusal: Json;
        try { refusal = text ? JSON.parse(text) : {}; } catch { refusal = { raw: text }; }
        return { status: resp.status, refusal, answeredAt, ended: Promise.resolve({ events: [], liveUntil: answeredAt }) };
    }
    const ended = (async () => {
        const events: Json[] = [];
        let liveUntil = answeredAt;
        const reader = resp.body!.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        for (;;) {
            const { value, done } = await reader.read();
            buffer += decoder.decode(value, { stream: !done });
            let cut: number;
            while ((cut = buffer.indexOf('\n\n')) >= 0) {
                const frame = buffer.slice(0, cut);
                buffer = buffer.slice(cut + 2);
                const data = frame.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('');
                if (data) {
                    const event = JSON.parse(data);
                    events.push(event);
                    if (isRunOutput(event)) liveUntil = Date.now();
                }
            }
            if (done) break;
        }
        return { events, liveUntil };
    })();
    return { status: 200, refusal: null, answeredAt, ended };
}

/** A run that keeps producing output for several seconds (about a thousand tokens), so the runs of a measurement overlap and a
 *  slow answer still arrives while they do. */
const RUN_PROMPT = 'Write the numbers from 1 to 600, one per line, and nothing else.';
/** Tries of a step before giving up on one whose admitted runs stayed live until every start was answered. */
const ATTEMPTS = 3;

function terminalEvents(events: Json[]): Json[] {
    return events.filter((e) => typeof e.type === 'string' && /^run\.(completed|failed|cancelled|expired)$/.test(e.type));
}

function isCapRefusal(s: Started): boolean {
    return s.status === 429 && CAP_CODES.has(s.refusal?.errorCode);
}

/** One chat call; resolves to the HTTP status and error code of a refusal, or 200 once the stream ended. */
async function chatOnce(): Promise<{ status: number; errorCode?: string }> {
    const resp = await fetch(`${baseUrl()}/v1/chat`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey()}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: [{ role: 'user', content: 'Reply with the single word: ok.' }], maxTokens: 256 }),
        signal: AbortSignal.timeout(STREAM_TIMEOUT_MS),
    });
    const text = await resp.text();   // the whole stream: the call has ended when this returns
    if (resp.status === 200) return { status: 200 };
    let body: Json = {};
    try { body = text ? JSON.parse(text) : {}; } catch { body = {}; }
    return { status: resp.status, errorCode: body.errorCode };
}

describe('concurrent writes of one account are queued, not refused', () => {
    const tag = uniqueTag();
    const scriptName = `smoke-concurrent-${tag}`;
    const scriptIds: string[] = [];
    const folderIds: string[] = [];
    const agentIds: string[] = [];

    /** Best-effort delete with the key that created the object; a refusal is warned about, never silent. */
    const remove = (label: string, path: string) => tryCleanup(label, async () => {
        const r = await call('DELETE', path, undefined, true);
        // a 404 is warned about too: everything deleted here was created by this run, with this key
        if (r.status >= 300) throw new Error(`${r.status} ${r.body.errorCode ?? ''}`.trim());
    });

    beforeAll(async () => {
        const pushed = await call('POST', '/v1/scripts', {
            name: scriptName,
            source: 'var f = vectros.folders.create({ name: input.params.name }); ({ id: f.id });',
        }, true);
        if (pushed.status !== 201) throw new Error(`script push failed: ${pushed.status} ${JSON.stringify(pushed.body)}`);
        scriptIds.push(pushed.body.id);
    });

    afterAll(async () => {
        for (const id of folderIds) await remove(`delete folder ${id}`, `/v1/folders/${id}`);
        for (const id of agentIds) {
            await remove(`retire agent ${id}`, `/v1/agents/${id}`);
            await remove(`purge agent ${id}`, `/v1/agents/${id}?purge=true`);
        }
        for (const id of scriptIds) await remove(`delete script ${id}`, `/v1/scripts/${id}`);
    });

    test(`${COMMITS} script commits at once all commit, and all are counted`, async () => {
        const before = await call('GET', '/v1/usage', undefined, true);
        expect(before.status).toBe(200);
        const executionsBefore: number = before.body.execution?.executions ?? 0;

        const replies = await Promise.all(Array.from({ length: COMMITS }, (_, i) => commitOnce(scriptName, `concurrent ${tag} ${i}`)));
        for (const r of replies) if (r.status === 200 && r.body.result?.id) folderIds.push(r.body.result.id);
        const refused = replies.filter((r) => r.status !== 200).map((r) => `${r.status} ${r.body.errorCode ?? ''}`.trim());
        expect(refused).toEqual([]);
        // every commit created a folder and said which: one without an id would be left behind
        expect(folderIds).toHaveLength(COMMITS);

        let executions = executionsBefore;
        for (let i = 0; i < 30 && executions < executionsBefore + COMMITS; i++) {
            await sleep(2000);
            const after = await call('GET', '/v1/usage', undefined, true);
            if (after.status === 200) executions = after.body.execution?.executions ?? executions;
        }
        expect(executions).toBeGreaterThanOrEqual(executionsBefore + COMMITS);
    }, 300_000);

    (RUNS_ENABLED ? test : test.skip)('run starts and chat calls at once on one balance: exactly the cap starts, none is refused as busy', async () => {
        const agent = async (i: number): Promise<string> => {
            const create = () => call('POST', '/v1/agents', {
                name: `${tag}-concurrent-${i}`,
                description: 'Smoke test agent: writes a short list.',
                model: MODEL,
                system: 'Do exactly what is asked.',
                tools: [{ name: 'records_query' }],
                limits: { maxSteps: 1, maxTokensPerCall: 2048, maxToolCalls: 1 },
                budget: { maxInferenceCents: runCapCents },
            }, true);
            let a = await create();
            // the platform's per-run floor is above the guess: adopt the floor the refusal names, once, and create again (nothing was
            // stored by the refused create). A floor that is missing, not a number, or not above the guess is a real failure.
            if (a.status === 400 && a.body?.errorCode === 'BUDGET_TOO_LOW') {
                const floor = Number(a.body?.minimumCents);
                if (!Number.isInteger(floor) || floor <= runCapCents) {
                    throw new Error(`agent create refused BUDGET_TOO_LOW without a usable minimumCents above ${runCapCents}: ${JSON.stringify(a.body)}`);
                }
                runCapCents = floor;
                a = await create();
            }
            if (a.status !== 201) throw new Error(`agent create failed: ${a.status} ${JSON.stringify(a.body)}`);
            agentIds.push(a.body.id);
            return a.body.id;
        };

        // reads every admitted stream to its end (which also frees its slot) and says what the judge needs of each start
        const observe = (results: Started[]): Promise<Array<BurstStart & { line: string }>> => {
            const from = Math.min(...results.map((r) => r.answeredAt));
            return Promise.all(results.map(async (s) => {
                const { events, liveUntil } = await s.ended;
                const admitted = s.status === 200;
                if (admitted) expect(terminalEvents(events)).toHaveLength(1);
                const end = terminalEvents(events)[0];
                const line = admitted
                    ? `started: answered +${s.answeredAt - from} ms, last output +${liveUntil - from} ms, ${end?.type} ${end?.status}${end?.errorCode ? ` ${end.errorCode}` : ''} settled=${end?.settled}`
                    : `refused: answered +${s.answeredAt - from} ms`;
                return { admitted, answeredAt: s.answeredAt, liveUntil, line };
            }));
        };

        // 1. measure the cap: one start after another, each left running, until the first refusal
        let n = 0;
        let calibrated: BurstVerdict = 'inconclusive';
        let timings: string[] = [];
        for (let attempt = 1; attempt <= ATTEMPTS && calibrated === 'inconclusive'; attempt++) {
            const results: Started[] = [];
            for (let i = 0; i <= RUN_HOST_STREAMS; i++) {
                // a repeated measurement reuses its agents: their names are taken
                const s = await startRun(agentIds[i] ?? await agent(i), `${tag}-cal${attempt}-${i}`);
                results.push(s);
                if (s.status !== 200) {
                    expect(isCapRefusal(s) ? 'a cap refusal' : `${s.status} ${JSON.stringify(s.refusal)}`).toBe('a cap refusal');
                    break;
                }
            }
            const seen = await observe(results);
            n = seen.filter((r) => r.admitted).length;
            if (n === RUN_HOST_STREAMS + 1 && RUN_CAP === undefined) {
                // every start was admitted: this key's per-user cap is above what the spec can measure without exceeding what the
                // run service streams at once, so the burst cannot be judged here. Nothing about the run part was checked.
                console.warn(`the per-user run cap is above ${RUN_HOST_STREAMS}: ${n} starts were all admitted; the run part checked nothing`);
                return;
            }
            // measured only when a start was refused while every run admitted before it was still live: otherwise a slot may have
            // been free again, and n is not the cap
            calibrated = n < results.length ? judgeBurst(n, seen) : 'inconclusive';
            timings = seen.map((r) => r.line);
            if (calibrated === 'inconclusive') {
                console.warn(`cap measurement ${attempt} measured nothing: ${timings.join('; ')}`);
                await sleep(2000);
            }
        }
        // the timings travel with the verdict so a failure shows them
        expect({ calibrated, timings }).toEqual({ calibrated: 'held', timings });
        expect(n).toBeGreaterThanOrEqual(1);
        expect(n).toBeLessThanOrEqual(RUN_HOST_STREAMS);
        if (RUN_CAP !== undefined) expect(n).toBe(RUN_CAP);

        // 2. the burst: N + 2 starts (at most what the run host serves) beside as many chat calls, all at once
        const size = Math.min(n + 2, RUN_HOST_STREAMS);
        const ids: string[] = [];
        for (let i = 0; i < size; i++) ids.push(agentIds[i] ?? await agent(100 + i));
        let verdict: BurstVerdict = 'inconclusive';
        for (let attempt = 1; attempt <= ATTEMPTS && verdict === 'inconclusive'; attempt++) {
            const [runResults, chatResults] = await Promise.all([
                Promise.all(ids.map((id, i) => startRun(id, `${tag}-burst${attempt}-${i}`))),
                Promise.all(Array.from({ length: size }, () => chatOnce())),
            ]);
            const busy = [
                ...runResults.filter((s) => s.status === 429 && s.refusal?.errorCode === 'BALANCE_BUSY').map(() => 'run 429 BALANCE_BUSY'),
                ...runResults.filter((s) => s.status === 503).map((s) => `run 503 ${s.refusal?.errorCode ?? ''}`),
                ...chatResults.filter((c) => c.errorCode === 'BALANCE_BUSY' || c.status === 503).map((c) => `chat ${c.status} ${c.errorCode ?? ''}`),
            ];
            expect(busy).toEqual([]);
            expect(runResults.filter((s) => s.status !== 200 && !isCapRefusal(s)).map((s) => `${s.status} ${JSON.stringify(s.refusal)}`)).toEqual([]);
            const seen = await observe(runResults);
            expect(chatResults.filter((c) => c.status !== 200).map((c) => `${c.status} ${c.errorCode ?? ''}`)).toEqual([]);
            verdict = judgeBurst(n, seen);
            timings = seen.map((r) => r.line);
            if (verdict === 'inconclusive') {
                // more starts than the cap is legitimate here when a run finished early and freed its slot, so it is only reported
                const started = seen.filter((r) => r.admitted).length;
                console.warn(`burst ${attempt} measured nothing (${started} started, cap ${n}): ${timings.join('; ')}`);
                await sleep(2000);
            }
        }
        expect({ verdict, timings }).toEqual({ verdict: 'held', timings });

        // 3. the slots came back: with every run ended, a run starts again
        const again = await startRun(ids[0], `${tag}-after`);
        expect(again.status).toBe(200);
        expect(terminalEvents((await again.ended).events)).toHaveLength(1);
    }, 600_000);
});
