/**
 * erasure-requests.spec.ts — POST/GET /v1/erasure-requests.
 *
 * Exercises the public HTTP contract of this surface end-to-end.
 * This proves the black-box contract: submit,
 * poll to completion, and verify the certificate's own claims against the
 * ACTUAL post-erasure state (a row it says was deleted really 404s; a row
 * it says was shared/retained really still reads) — not just that the API
 * returned 200.
 *
 * SAFETY: the subject is a brand-new, uniquely-tagged user created by this
 * test and used by nothing else — erasure only ever removes rows that
 * subject SOLELY owns, and `contextScope` is pinned to a throwaway context
 * this test also creates, rather than left to sweep every context of the
 * account (omitting `contextScope` does exactly that, on a shared account it is
 * slow, and pinning is the deliberate, documented-safe habit). Because the
 * request lists only one context, the subject's account-wide identity is
 * deliberately kept and the certificate reports `identityRetained` — the test
 * asserts that, then removes the subject itself.
 * Requires a ROOT api key (createErasureRequest 403s any scoped credential).
 *
 * A caller-supplied context scope must be HONORED, not silently ignored in favor
 * of a full-tenant discovery pass: ignoring it can union in unrelated contexts
 * and keep the job ticking indefinitely without ever reaching a terminal
 * status. That is a bug class distinct from the convergence behaviour below —
 * "convergence is slow, not broken" does not excuse an ignored scope.
 *
 * CONVERGENCE IS SLOW, NOT BROKEN. This is an asynchronous job; it takes roughly 22-25
 * minutes to reach a terminal status even for this test's minimal two-record shape,
 * because it erases audit history written moments before (see
 * `AUDIT_ERASE_WRITER_WINDOW_MS`). `ERASURE_DONE_TIMEOUT_MS` below is set above that. `SMOKE_SKIP_SLOW=true`
 * (see `SKIP_SLOW` below) skips this test for a faster local iteration loop.
 *
 * WRITE GATE. While a `purge` erasure runs, a write that would leave a row the erasure deletes is refused with
 * `409 SUBJECT_ERASURE_IN_PROGRESS`. The org purge case proves it: a record whose only owner is the org being erased cannot be
 * created in the erased context. The refusal lasts until the purged audit history is confirmed gone (minutes), so it is
 * not a race. The write is tried once the request reads processing and retried within the sweep's budget, because an instance
 * may answer from a read made up to two minutes before the marker was written.
 */
import type { Vectros } from '@vectros-ai/sdk';
import { createHash } from 'crypto';
import { client, getScopedClient } from '../src/client';
import { rateLimitAwareFetch } from '../src/rateLimitFetch';
import { uniqueTag, tryCleanup, sleep, SKIP_SLOW, withRateLimitRetry, AUDIT_ERASE_WRITER_WINDOW_MS, canonicalJson } from '../src/helpers';

/** Reads an erasure request as the API sends it (not through the SDK's types), so the certificate is the copy a client holds. */
async function rawErasureRequest(requestId: string): Promise<{ deletionCertificate?: Record<string, unknown> }> {
    const base = (process.env.VECTROS_API_BASE_URL ?? '').replace(/\/+$/, '');
    const resp = await rateLimitAwareFetch(`${base}/v1/erasure-requests/${encodeURIComponent(requestId)}`, {
        headers: { Authorization: `Bearer ${process.env.VECTROS_API_KEY}` },
    });
    expect(resp.status).toBe(200);
    return resp.json() as Promise<{ deletionCertificate?: Record<string, unknown> }>;
}

interface MintedToken { token: string; expiresAt: number; }
interface ErasureResponse {
    requestId?: string;
    status?: 'accepted' | 'processing' | 'completed' | 'failed';
    failureReason?: string;
    certificate?: {
        contextsSwept?: string[];
        danglingReferences?: number;
        sharedRowsSkipped?: number;
        identityRetained?: boolean;
    };
}

/** Budget for the erasure job to reach a terminal status, for this shape (one
 *  solely-owned + one co-owned record, one context). Measured: the
 *  sweep takes about 10-12 minutes, and releasing the request then waits for
 *  the audit history written moments before to be confirmed erased, which takes
 *  the whole audit-erase writer window; 22-25 minutes in all. The budget is the
 *  sweep's 12 minutes, the window, and 7 minutes of headroom. */
const ERASURE_SWEEP_MS = 12 * 60_000;
const ERASURE_DONE_TIMEOUT_MS = ERASURE_SWEEP_MS + AUDIT_ERASE_WRITER_WINDOW_MS + 7 * 60_000;

async function pollErasureUntilDone(requestId: string): Promise<ErasureResponse> {
    let deadline = Date.now() + ERASURE_DONE_TIMEOUT_MS;
    let last: ErasureResponse = {};
    while (Date.now() < deadline) {
        // Rate-limit aware: `rateLimitAwareFetch` pays a 429's Retry-After silently inside this
        // one await (up to ~120s), which on a fixed deadline starves the poll and reports a
        // timeout that looks like the thing never happening. Extend by exactly what was paid.
        last = (await withRateLimitRetry(() => client.compliance.getErasureRequest({ id: requestId }),
            (waitedMs) => { deadline += waitedMs; })) as ErasureResponse;
        if (last.status === 'completed' || last.status === 'failed') return last;
        await sleep(10_000);
    }
    throw new Error(`erasure request ${requestId} did not reach a terminal status within ${ERASURE_DONE_TIMEOUT_MS}ms (last: ${JSON.stringify(last)})`);
}

describe('erasure requests', () => {
    // Contexts the slow test creates, removed here as well as in its own finally: the setup between creating
    // them and entering the try can throw, and a context left behind counts against the tenant's context cap.
    const contextsToRemove: string[] = [];
    afterAll(async () => {
        for (const id of contextsToRemove) {
            await tryCleanup('context', () => client.auth.deleteAppContext({ contextId: id, confirm: id }));
        }
    });

    // SLOW — real convergence takes roughly 22-25 minutes; see the file
    // header. Gated per-test (not per-describe) so SKIP_SLOW doesn't also
    // drop the fast 403-refusal test below — mirrors app-contexts.spec.ts's
    // own per-test SLOW gate.
    //
    // The three slow erasures in this file run CONCURRENTLY (`test.concurrent`): each is mostly waiting, and
    // run one after another they would take over an hour. They are independent by construction. Each creates its
    // own fresh subject (this test a user, the purge tests an org entity and an entity of a namespace registered
    // for that test alone), and each request's `contextScope` names only contexts that test created. A request
    // affects only its own subject and only the contexts it names: the write refusal and the credential refusal
    // during an erasure apply to the contexts the request covers, and a second request is superseded only when it
    // names the SAME subject. No test reads or writes another's subject or contexts, so neither can see the other's
    // erasure. Each keeps its own budget and its own assertions, and Jest reports each one separately.
    (SKIP_SLOW ? test.skip : test.concurrent)('submits, converges to completed, and the certificate\'s claims match the actual post-erasure state', async () => {
        const ctxId = ('erase' + uniqueTag()).slice(0, 31);
        contextsToRemove.push(ctxId);
        await client.auth.createAppContext({ body: { contextId: ctxId, name: 'erasure-requests spec' } });

        const subject = await client.identity.createUser({ body: { externalId: uniqueTag() } });
        const org = await client.identity.createEntity({ namespace: 'org', body: {
            externalId: 'erasure-org-' + uniqueTag(), name: 'Erasure Spec Org',
        } });

        await client.auth.createAccessProfile({
            contextId: ctxId,
            body: {
                principalId: `usr_${subject.id}`,
                // TWO clauses, not one clause naming both dimensions: a
                // clause's data_scope keys must ALL match the resulting
                // ownership (a single clause naming both
                // userId and scope:org refused a create whose ownership was
                // userId-only, i.e. it demanded EVERY named dimension be
                // present, not just narrowed one that happened to apply).
                // Clause A covers the solely-owned record (userId only);
                // clause B covers the co-owned one (userId + scope:org,
                // matching that record's actual resulting ownership exactly).
                scopes: [
                    {
                        allowed_actions: ['records:c', 'records:r', 'schemas:r'],
                        data_scope: { userId: [subject.id!] } as unknown as Vectros.ScopeClause['data_scope'],
                    },
                    {
                        allowed_actions: ['records:c'],
                        data_scope: { userId: [subject.id!], 'scope:org': [org.id!] } as unknown as Vectros.ScopeClause['data_scope'],
                    },
                ],
            },
        });
        // A second context the request will NOT name, holding a profile for the same principal. It is the
        // control for the profile assertion below: it shows the check can tell a swept profile from a
        // surviving one, and that a partial scope leaves the contexts it did not list alone.
        const otherCtxId = ('eraseother' + uniqueTag()).slice(0, 31);
        contextsToRemove.push(otherCtxId);
        await client.auth.createAppContext({ body: { contextId: otherCtxId, name: 'erasure-requests spec (unlisted)' } });
        await client.auth.createAccessProfile({
            contextId: otherCtxId,
            body: {
                principalId: `usr_${subject.id}`,
                scopes: [{
                    allowed_actions: ['records:r'],
                    data_scope: { userId: [subject.id!] } as unknown as Vectros.ScopeClause['data_scope'],
                }],
            },
        });
        const minted = await client.auth.createScopedKey({
            keyName: 'erasure-subject-' + uniqueTag(),
            tenantId: process.env.VECTROS_LIVE_TENANT_ID!, contextId: ctxId, userId: subject.id!,
        });
        const subjectApi = getScopedClient(minted.rawKey!);

        // Schemas are context-scoped — a root create with no context binding
        // lands elsewhere (RESERVED_DEFAULT), unreachable from a credential
        // confined to ctxId. An identity-less token confined to ctxId (no
        // owner stamped) is the same "ownerless bootstrap" pattern
        // app-contexts.spec.ts uses to seed its own first-of-type schema.
        const bootstrap = (await client.auth.mintToken({
            contextId: ctxId, scope: { allowedActions: ['schemas:c', 'schemas:r'] },
        })) as MintedToken;
        const ownerlessApi = getScopedClient(bootstrap.token);

        const recordType = `smoke_erasure_${uniqueTag()}`;
        const schema = await ownerlessApi.schemas.createSchema({ body: {
            typeName: recordType, displayName: 'Erasure Probe', indexMode: 'NONE',
            allowedSurfaces: ['record'],
            fields: [{ fieldId: 'note', fieldType: 'string', required: false }],
        } });

        // Solely-owned: stamped with the subject's own userId only (no scopes) —
        // this row must be GONE after erasure.
        const solelyOwned = await subjectApi.records.createRecord({ body: {
            typeName: recordType, schemaId: schema.id!, payload: { note: 'solely owned' },
        } });
        // Co-owned: ALSO scoped to the org — a second live ownership dimension
        // beyond the subject, so this row must SURVIVE erasure (reported as
        // shared, never deleted).
        const coOwned = await subjectApi.records.createRecord({ body: {
            typeName: recordType, schemaId: schema.id!, payload: { note: 'co-owned with org' },
            scopes: [`org:${org.id}`],
        } });

        let requestId: string | undefined;
        try {
            const submitted = (await client.compliance.createErasureRequest({
                subjectType: 'user', subjectId: subject.id!, contextScope: [ctxId],
            })) as ErasureResponse;
            requestId = submitted.requestId;
            expect(requestId).toBeTruthy();
            expect(['accepted', 'processing']).toContain(submitted.status);

            const done = await pollErasureUntilDone(requestId!);
            expect(done.status).toBe('completed');
            expect(done.certificate?.contextsSwept ?? []).toContain(ctxId);
            // The certificate's own claim: at least one shared row was skipped
            // (our co-owned record) and reported, not silently ignored.
            expect(done.certificate?.sharedRowsSkipped ?? 0).toBeGreaterThanOrEqual(1);

            // a completed request carries its deletion certificate, and its fingerprint is the SHA-256 of the
            // certificate's canonical JSON without the `fingerprint` member, so a client can recompute it from its own copy.
            const { deletionCertificate: deletion } = await rawErasureRequest(requestId!);
            expect(deletion).toMatchObject({ kind: 'subject_erasure', requestId, fingerprintAlgorithm: 'SHA-256' });
            const { fingerprint, ...rest } = deletion!;
            expect(fingerprint).toMatch(/^[0-9a-f]{64}$/);
            expect(createHash('sha256').update(canonicalJson(rest), 'utf8').digest('hex')).toBe(fingerprint);

            // Verify the certificate's claims against ACTUAL state, not just its
            // own say-so: the solely-owned record is really gone...
            await expect(client.records.getRecord({ id: solelyOwned.id! }))
                .rejects.toMatchObject({ statusCode: 404 });
            // ...and the co-owned one really still reads (shared rows are
            // reported, never deleted).
            const stillThere = await client.records.getRecord({ id: coOwned.id! });
            expect(stillThere.id).toBe(coOwned.id);

            // The subject's identity is account-wide, and this request named only ONE of the
            // account's contexts — so the identity must be KEPT, and the certificate must say so.
            // Deleting it on a partial scope would strand every context the request did not list:
            // the subject would no longer resolve, so a follow-up request could not reach them.
            expect(done.certificate?.identityRetained).toBe(true);
            const stillResolves = await client.identity.getUser({ id: subject.id! });
            expect(stillResolves.id).toBe(subject.id);

            // The subject's access profile in the context the request DID name is gone. A profile is a
            // per-context grant keyed by the principal's prefixed id; an erasure that looked it up by the
            // bare id would match nothing and leave the grant behind, so this is checked against state.
            await expect(client.auth.getAccessProfile({ contextId: ctxId, principalId: `usr_${subject.id}` }))
                .rejects.toMatchObject({ statusCode: 404 });
            // Control: the profile in the context the request did NOT name is untouched.
            const untouched = await client.auth.getAccessProfile({
                contextId: otherCtxId, principalId: `usr_${subject.id}`,
            });
            expect(untouched.principalId).toBe(`usr_${subject.id}`);
        } finally {
            // Best-effort only, and unconditional even for the subject/solely-owned
            // record: on the HAPPY path a completed erasure has already removed both
            // (their delete calls below just 404 harmlessly, swallowed by
            // tryCleanup) — but `pollErasureUntilDone` can also return a terminal
            // `status: 'failed'` (not a thrown exception) and reach the
            // `expect(done.status).toBe('completed')` line above, which throws
            // WITHOUT the erasure having removed anything. Cleaning up
            // unconditionally here (rather than assuming "completed ⇒ already gone")
            // avoids leaking the subject/record on that path.
            await tryCleanup('solely-owned record', () => client.records.deleteRecord({ id: solelyOwned.id! }));
            await tryCleanup('co-owned record', () => client.records.deleteRecord({ id: coOwned.id! }));
            await tryCleanup('schema', () => client.schemas.deleteSchema({ id: schema.id! }));
            await tryCleanup('subject user', () => client.identity.deleteUser({ id: subject.id! }));
            await tryCleanup('org entity', () => client.identity.deleteEntity({ namespace: 'org', id: org.id! }));
            await tryCleanup('context', () => client.auth.deleteAppContext({ contextId: ctxId, confirm: ctxId }));
            await tryCleanup('unlisted context', () =>
                client.auth.deleteAppContext({ contextId: otherCtxId, confirm: otherCtxId }));
        }
    }, ERASURE_DONE_TIMEOUT_MS + 60_000);

    test('a scoped credential is refused (403) — erasure requires a root API key', async () => {
        const minted = (await client.auth.mintToken({
            scope: { allowedActions: ['records:r'] },
        })) as MintedToken;
        const scoped = getScopedClient(minted.token);
        await expect(scoped.compliance.createErasureRequest({
            subjectType: 'user', subjectId: '00000000-0000-0000-0000-000000000000',
        })).rejects.toMatchObject({ statusCode: 403 });
    });

    // `purge` removes a subject's audit history, for a user or an entity-backed namespace. A request is checked for its subject
    // first: an unknown subject is refused with 400 before anything is erased, whatever its type, and neither call
    // creates a job.
    describe('auditDisposition purge', () => {
        const unknownSubject = '00000000-0000-0000-0000-000000000000';
        const refusal = async (subjectType: string): Promise<{ statusCode?: number; body?: { message?: string } }> => {
            try {
                await client.compliance.createErasureRequest({
                    subjectType, subjectId: unknownSubject, auditDisposition: 'purge',
                });
            } catch (err) {
                return err as { statusCode?: number; body?: { message?: string } };
            }
            throw new Error('expected the request to be refused');
        };

        test('an unknown user subject is refused with 400, naming the subject', async () => {
            const rejected = await refusal('user');
            expect(rejected.statusCode).toBe(400);
            expect(rejected.body?.message ?? '').toMatch(/No such user subject/);
        });

        test('an unknown subject of another type is refused the same way: purge is not limited by subject type', async () => {
            const rejected = await refusal('smoke_custom');
            expect(rejected.statusCode).toBe(400);
            expect(rejected.body?.message ?? '').toMatch(/No such smoke_custom subject/);
        });

        // The positive half: `purge` is ACCEPTED for an org and for an entity of a namespace registered here (entity-backed),
        // not only for a user. Each case is its own concurrent test (see the note on the first slow test): a fresh subject
        // that owns nothing, and a request naming one fresh context of that test's own, so the sweep is small; the subject's
        // identity is kept (a partial request), and removed below.
        const purgeCompletes = async (kind: 'org' | 'entity-backed') => {
            const ctxId = ('erasepurge' + uniqueTag()).slice(0, 31);
            contextsToRemove.push(ctxId);
            await client.auth.createAppContext({ body: { contextId: ctxId, name: `erasure-requests spec (purge, ${kind})` } });
            let namespace = 'org';
            if (kind === 'entity-backed') {
                namespace = ('erasens' + uniqueTag()).toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 32);
                await client.identity.registerNamespace({ body: {
                    namespace, specificityRank: 10_000 + Math.floor(Math.random() * 900_000), entityBacked: true,
                } });
            }
            let entityId: string | undefined;
            let schemaId: string | undefined;
            const probeRecords: string[] = [];
            try {
                const entity = await client.identity.createEntity({ namespace, body: {
                    externalId: `erasure-purge-${kind}-` + uniqueTag(), name: `Erasure Purge ${kind}`,
                } });
                entityId = entity.id!;
                // For the org case, a write the erasure would undo is refused while it runs (409 SUBJECT_ERASURE_IN_PROGRESS). The
                // schema comes from an identity-less token confined to the context, made before the request so it is not a write under
                // the erasure. The record writes come from a token confined to the org (`scope:org`), with no user: a create is
                // refused (400) unless the granting clause matches the record's ownership, and a record it creates is owned by the org
                // alone, the row the erasure deletes.
                let probeApi: ReturnType<typeof getScopedClient> | undefined;
                let probeType = '';
                if (kind === 'org') {
                    const bootstrap = (await client.auth.mintToken({
                        contextId: ctxId, scope: { allowedActions: ['schemas:c', 'schemas:r'] },
                    })) as MintedToken;
                    probeType = `smoke_erasure_gate_${uniqueTag()}`;
                    const schema = await getScopedClient(bootstrap.token).schemas.createSchema({ body: {
                        typeName: probeType, displayName: 'Erasure Write Gate Probe', indexMode: 'NONE',
                        allowedSurfaces: ['record'], fields: [{ fieldId: 'note', fieldType: 'string', required: false }],
                    } });
                    schemaId = schema.id!;
                    const orgToken = (await client.auth.mintToken({
                        contextId: ctxId, scope: { allowedActions: ['records:c', 'records:r'], dataScope: { 'scope:org': [entityId] } },
                    })) as MintedToken;
                    probeApi = getScopedClient(orgToken.token);
                }
                const submitted = (await client.compliance.createErasureRequest({
                    subjectType: namespace, subjectId: entityId, contextScope: [ctxId], auditDisposition: 'purge',
                })) as ErasureResponse;
                expect(submitted.status).toBe('accepted');
                expect(submitted.requestId).toBeTruthy();
                if (probeApi) {
                    // The erasure writes its marker once the request is processing and its scope is resolved, and keeps it until the
                    // purged audit history is confirmed gone (the sweep, then the audit-erase writer window), so the refusal is not a
                    // race. Once the request reads processing, a write is retried until it is refused; an instance may answer from a
                    // read of up to two minutes before the marker, so the first writes can still succeed (the sweep deletes those rows,
                    // and the cleanup below removes any it left). The wait ends, with a message, if the request finishes first or the
                    // sweep's budget passes, well inside the marker's life.
                    let gateDeadline = Date.now() + ERASURE_SWEEP_MS;
                    let state: ErasureResponse = submitted;
                    while (state.status === 'accepted' && Date.now() < gateDeadline) {
                        await sleep(5_000);
                        state = (await withRateLimitRetry(() => client.compliance.getErasureRequest({ id: submitted.requestId! }),
                            (waitedMs) => { gateDeadline += waitedMs; })) as ErasureResponse;
                    }
                    if (state.status !== 'processing') {
                        throw new Error(`write gate: the request never read processing within ${ERASURE_SWEEP_MS / 60_000} minutes`
                            + ` (status ${state.status}), so the 409 could not be tried`);
                    }
                    let refusal: { statusCode?: number; body?: unknown } | undefined;
                    let writes = 0;
                    while (!refusal) {
                        if (Date.now() > gateDeadline) {
                            throw new Error(`write gate: ${writes} write(s) of a record owned only by the org being erased were accepted and`
                                + ` none refused within ${ERASURE_SWEEP_MS / 60_000} minutes of the request; expected 409 SUBJECT_ERASURE_IN_PROGRESS`);
                        }
                        try {
                            const created = await probeApi.records.createRecord({ body: {
                                typeName: probeType, schemaId: schemaId!, payload: { note: 'owned by the org being erased' },
                                scopes: [`org:${entityId}`],
                            } });
                            probeRecords.push(created.id!);
                            writes++;
                        } catch (e) {
                            // a 429, a 5xx or an error with no HTTP status (the network) is transient and retried; any other status is the answer
                            const err = e as { statusCode?: number; body?: unknown };
                            if (err.statusCode !== undefined && err.statusCode !== 429 && err.statusCode < 500) { refusal = err; break; }
                        }
                        const now = (await withRateLimitRetry(() => client.compliance.getErasureRequest({ id: submitted.requestId! }),
                            (waitedMs) => { gateDeadline += waitedMs; })) as ErasureResponse;
                        if (now.status === 'completed' || now.status === 'failed') {
                            throw new Error(`write gate: the request reached ${now.status} after ${writes} accepted write(s) and no 409`);
                        }
                        await sleep(10_000);
                    }
                    if (refusal.statusCode !== 409) {
                        throw new Error(`write gate: the write was refused with ${refusal.statusCode}, not 409: ${JSON.stringify(refusal.body)}`);
                    }
                    expect((refusal.body as { errorCode?: string } | undefined)?.errorCode).toBe('SUBJECT_ERASURE_IN_PROGRESS');
                }
                const done = await pollErasureUntilDone(submitted.requestId!);
                expect(done.status).toBe('completed');
                expect(done.certificate?.identityRetained).toBe(true);
            } finally {
                for (const id of probeRecords) {
                    await tryCleanup('write-gate probe record', () => client.records.deleteRecord({ id }));
                }
                if (schemaId) {
                    const id = schemaId;
                    await tryCleanup('write-gate probe schema', () => client.schemas.deleteSchema({ id }));
                }
                if (entityId) {
                    const id = entityId;
                    await tryCleanup(`${kind} entity`, () => client.identity.deleteEntity({ namespace, id }));
                }
                if (kind === 'entity-backed') {
                    await tryCleanup('namespace', () => client.identity.deleteNamespace({ namespace }));
                }
                await tryCleanup('context', () => client.auth.deleteAppContext({ contextId: ctxId, confirm: ctxId }));
            }
        };

        // SLOW like the first test above, so gated the same way.
        (SKIP_SLOW ? test.skip : test.concurrent)('purge is accepted for an org, refuses a write it would undo (409), and completes', async () => {
            await purgeCompletes('org');
        }, ERASURE_DONE_TIMEOUT_MS + ERASURE_SWEEP_MS + 60_000);   // the write-gate wait (at most the sweep's budget) runs first

        (SKIP_SLOW ? test.skip : test.concurrent)('purge is accepted for an entity-backed namespace, and completes', async () => {
            await purgeCompletes('entity-backed');
        }, ERASURE_DONE_TIMEOUT_MS + 60_000);
    });
});

// -----------------------------------------------------------------------
// Metering — NOT covered here. The tenant+context burst limiter is the one
// mechanism a black-box smoke test could deterministically trigger
// (per-principal burst/quota and aggregate-banded billing are account
// settings with no public write path at all). But deliberately
// tripping it means sending enough requests within its 60s window to exceed
// the tenant's plan limit (a low default, but the tenant's
// actual plan/override isn't discoverable from smoke code, so the volume
// needed to trigger it safely can't be sized) — every OTHER spec in this
// suite already needs its own rate-limit-aware retry helper specifically
// because concurrent runs incidentally trip this same limiter; a test that
// deliberately maximizes that contention would make itself the noisiest
// neighbor on a resource every other spec already treats as scarce and
// shared. It is deliberately not exercised here.
