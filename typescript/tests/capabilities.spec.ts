/**
 * capabilities.spec.ts — `granted_capabilities` on a scope clause
 * (role or access profile) — named platform capabilities that reach across a
 * partition boundary, which `allowed_actions` cannot express.
 *
 * Every capability-bearing credential in this file is a real ssk_* scoped
 * key, minted via an access profile carrying `granted_capabilities` +
 * `createScopedKey` — NOT `mintToken`, whose `ScopeRequest` has no
 * `grantedCapabilities` field at all (root-only inline minting deliberately
 * doesn't expose this axis; it is authored only through a role or access
 * profile's `ScopeClause`). This exercises the real authoring path a
 * customer would use.
 *
 * The three fail-closed rules apply to every capability uniformly, so they're
 * asserted once here rather than once per capability:
 *   - an ABSENT or empty list grants no capability (silence, not a wildcard)
 *   - an UNRECOGNIZED name denies the WHOLE clause, not just that capability
 *   - a `"*"` in allowed_actions confers ZERO capabilities (never a wildcard)
 *
 * A capability only relaxes WHO an effect may target, never WHAT scope the resulting credential
 * or profile may carry. The pre-existing rule that the scope a write confers on some OTHER
 * resource (a delegated key, an invited member's new profile) must be a subset of the CALLER's
 * own held scope still applies on top of a capability grant — it is a separate check with a
 * separate purpose. So a caller minted with only the capability-relevant action (`keys:c`,
 * `profiles:c`) also needs the scope it's about to confer (`records:r` below) on its OWN token,
 * or the write is refused regardless of the capability.
 *
 * Every key below is minted for its own new user, also when one test mints two: a scoped API key's
 * effective permissions are resolved from its access profile and can be cached for up to 5 minutes,
 * so a "before the capability was granted" call and an "after" call for one user in quick succession
 * can both see the earlier, narrower permissions.
 */
import type { Vectros } from '@vectros-ai/sdk';
import { VectrosClient } from '@vectros-ai/sdk';
import { rateLimitAwareFetch } from '../src/rateLimitFetch';
import { client, getScopedClient } from '../src/client';
import { uniqueTag, tryCleanup, sleep, pollUntil, pollUntilIndexed, collectStream } from '../src/helpers';

interface MintedToken { token: string; expiresAt: number; }

async function mintCapableKey(
    ctxId: string, userId: string, allowedActions: string[], grantedCapabilities?: string[],
): Promise<{ scoped: VectrosClient; keyId: string }> {
    const principalId = `usr_${userId}`;
    // Give every call its own user: a running server can keep judging a user by the profile it read
    // before, for up to 5 minutes, so a profile widened by a second call for the same user may not be
    // in effect yet.
    await client.auth.createAccessProfile({
        contextId: ctxId,
        upsert: true,
        body: {
            principalId,
            scopes: [{ allowed_actions: allowedActions, granted_capabilities: grantedCapabilities }],
        },
    });
    const key = await client.auth.createScopedKey({
        keyName: 'cap-' + uniqueTag(),
        tenantId: process.env.VECTROS_LIVE_TENANT_ID!,
        contextId: ctxId,
        userId,
    });
    return {
        // shared per-tenant burst limit — see src/rateLimitFetch.ts
        scoped: new VectrosClient({ token: key.rawKey!, environment: process.env.VECTROS_API_BASE_URL!, fetch: rateLimitAwareFetch, maxRetries: 0 }),
        keyId: key.keyId!,
    };
}

describe('capabilities (granted_capabilities)', () => {
    let ctxId: string;
    let userId: string;

    beforeAll(async () => {
        expect(process.env.VECTROS_LIVE_TENANT_ID).toBeTruthy();
        ctxId = ('cap' + uniqueTag()).slice(0, 31);
        await client.auth.createAppContext({ body: { contextId: ctxId, name: 'capabilities spec' } });
        const user = await client.identity.createUser({ body: { externalId: uniqueTag() } });
        userId = user.id!;
    });

    afterAll(async () => {
        await tryCleanup('profile', () => client.auth.deleteAccessProfile({ contextId: ctxId, principalId: `usr_${userId}` }));
        await tryCleanup('user', () => client.identity.deleteUser({ id: userId }));
        await tryCleanup('context', () => client.auth.deleteAppContext({ contextId: ctxId, confirm: ctxId }));
    });

    // -----------------------------------------------------------------------
    // The three fail-closed rules
    // -----------------------------------------------------------------------

    test('an unrecognized capability name denies the WHOLE clause, not just that name', async () => {
        const ctx = ('capu' + uniqueTag()).slice(0, 31);
        await client.auth.createAppContext({ body: { contextId: ctx, name: 'unrecognized cap' } });
        const user = await client.identity.createUser({ body: { externalId: uniqueTag() } });
        try {
            // The clause ALSO grants an ordinary, otherwise-unconditional records:r — if the
            // unrecognized capability name only denied ITSELF, this read would still succeed.
            await expect(
                mintCapableKey(ctx, user.id!, ['records:r'], ['not-a-real-capability'])
            ).rejects.toMatchObject({ statusCode: 400 });
        } finally {
            await tryCleanup('profile', () => client.auth.deleteAccessProfile({ contextId: ctx, principalId: `usr_${user.id}` }));
            await tryCleanup('user', () => client.identity.deleteUser({ id: user.id! }));
            await tryCleanup('context', () => client.auth.deleteAppContext({ contextId: ctx, confirm: ctx }));
        }
    });

    test('public-publish and script-egress-declare are recognized names: a profile carrying them is accepted and reads back with them', async () => {
        // The opposite of the unrecognized-name case above: the two newest names must be on the list, or a role that grants them could not be written. The
        // clause is read back through the profile, so this proves the names are stored as granted, not merely tolerated on the way in.
        const user = await client.identity.createUser({ body: { externalId: uniqueTag() } });
        const principalId = `usr_${user.id}`;
        try {
            const created = await client.auth.createAccessProfile({
                contextId: ctxId,
                body: { principalId, scopes: [{ allowed_actions: ['schemas:cu', 'scripts:c'], granted_capabilities: ['public-publish', 'script-egress-declare'] }] },
            });
            expect(created.principalId).toBe(principalId);
            const loaded = await client.auth.getAccessProfile({ contextId: ctxId, principalId });
            const granted = ((loaded.scopes?.[0] as any)?.granted_capabilities ?? []) as string[];
            expect([...granted].sort()).toEqual(['public-publish', 'script-egress-declare']);
        } finally {
            await tryCleanup('profile', () => client.auth.deleteAccessProfile({ contextId: ctxId, principalId }));
            await tryCleanup('user', () => client.identity.deleteUser({ id: user.id! }));
        }
    });

    test('mcp-connect is a recognized name: a profile carrying it is accepted and reads back with it', async () => {
        // The capability a member needs to sign in through a hosted MCP connector. Read back through the profile, so this proves the name is
        // stored as granted, not merely tolerated on the way in.
        const user = await client.identity.createUser({ body: { externalId: uniqueTag() } });
        const principalId = `usr_${user.id}`;
        try {
            await client.auth.createAccessProfile({
                contextId: ctxId,
                body: { principalId, scopes: [{ allowed_actions: ['records:r'], granted_capabilities: ['mcp-connect'] }] },
            });
            const loaded = await client.auth.getAccessProfile({ contextId: ctxId, principalId });
            const granted = ((loaded.scopes?.[0] as any)?.granted_capabilities ?? []) as string[];
            expect(granted).toEqual(['mcp-connect']);
        } finally {
            await tryCleanup('profile', () => client.auth.deleteAccessProfile({ contextId: ctxId, principalId }));
            await tryCleanup('user', () => client.identity.deleteUser({ id: user.id! }));
        }
    });

    test('the access log filters by the kind of execution: a known kind answers 200, an unknown one 400', async () => {
        // Called over HTTP directly so the check does not depend on the SDK build knowing the parameter.
        const base = process.env.VECTROS_API_BASE_URL!.replace(/\/+$/, '');
        const get = (kind: string) => rateLimitAwareFetch(
            `${base}/v1/admin/access-log?${new URLSearchParams({ contextId: ctxId, actingViaKind: kind, limit: '5' })}`,
            { headers: { Authorization: `Bearer ${process.env.VECTROS_API_KEY}` } });
        const known = await get('mcp-connector');
        expect(known.status).toBe(200);
        const page = await known.json() as { data: Array<{ actingVia?: { kind?: string } }>, nextCursor: string | null };
        for (const entry of page.data) expect(entry.actingVia?.kind).toBe('mcp-connector');
        expect((await get('not-a-kind')).status).toBe(400);
    });

    test('a "*" in allowed_actions confers ZERO capabilities — it is not a wildcard here', async () => {
        // '*' would ordinarily satisfy almost any allowed_actions check; delegate-mint is the
        // cheapest capability to probe with no extra setup (binding a scoped key to a DIFFERENT
        // principal). A '*'-only credential must still be refused that, exactly like one with no
        // capabilities at all.
        const other = await client.identity.createUser({ body: { externalId: uniqueTag() } });
        await client.auth.createAccessProfile({
            contextId: ctxId,
            body: { principalId: `usr_${other.id}`, scopes: [{ allowed_actions: ['records:r'] }] },
        });
        try {
            const { scoped, keyId } = await mintCapableKey(ctxId, userId, ['*'], undefined);
            try {
                await expect(scoped.auth.createScopedKey({
                    keyName: 'wc-' + uniqueTag(),
                    tenantId: process.env.VECTROS_LIVE_TENANT_ID!,
                    contextId: ctxId,
                    userId: other.id!,
                })).rejects.toMatchObject({ statusCode: 403 });
            } finally {
                await tryCleanup('probe key', () => client.auth.revokeScopedKey({ keyId }));
            }
        } finally {
            await tryCleanup('other profile', () =>
                client.auth.deleteAccessProfile({ contextId: ctxId, principalId: `usr_${other.id}` }));
            await tryCleanup('other user', () => client.identity.deleteUser({ id: other.id! }));
        }
    });

    // -----------------------------------------------------------------------
    // member-lifecycle — elevates a BARE profiles:c/d grant to also create/
    // remove the tenant-wide identity, not just the in-context access profile
    // -----------------------------------------------------------------------

    describe('member-lifecycle', () => {
        // Each test below mints against a freshly created user rather than the shared beforeAll
        // one — see the file-top comment.
        test('bare profiles:c WITHOUT member-lifecycle cannot invite a brand-new member', async () => {
            // The caller holds records:r too, matching its positive twin below exactly — so the
            // ONLY difference between this test and that one is the capability. Without this, a
            // caller minted with just profiles:c would also be refused by the pre-existing
            // subset-of-caller rule (it doesn't hold the records:r the invite's new profile would
            // carry), and this test would pass identically whether or not member-lifecycle is
            // enforced at all.
            const user = await client.identity.createUser({ body: { externalId: uniqueTag() } });
            try {
                const { scoped, keyId } = await mintCapableKey(ctxId, user.id!, ['profiles:c', 'records:r'], undefined);
                try {
                    await expect(scoped.auth.createInvite({
                        email: `${uniqueTag()}@test.com`, contextId: ctxId, sendEmail: false,
                        accessProfile: { scopes: [{ allowed_actions: ['records:r'] }] },
                    })).rejects.toMatchObject({ statusCode: 403 });
                } finally {
                    await tryCleanup('probe key', () => client.auth.revokeScopedKey({ keyId }));
                }
            } finally {
                await tryCleanup('profile', () => client.auth.deleteAccessProfile({ contextId: ctxId, principalId: `usr_${user.id}` }));
                await tryCleanup('user', () => client.identity.deleteUser({ id: user.id! }));
            }
        });

        test('bare profiles:c WITH member-lifecycle can invite a brand-new member', async () => {
            // The invite's accessProfile.scopes (records:r) must ALSO be a subset of the caller's
            // own held scope, regardless of member-lifecycle — see the file-top comment.
            const user = await client.identity.createUser({ body: { externalId: uniqueTag() } });
            try {
                const { scoped, keyId } = await mintCapableKey(
                    ctxId, user.id!, ['profiles:c', 'records:r'], ['member-lifecycle']);
                try {
                    const invite = await scoped.auth.createInvite({
                        email: `${uniqueTag()}@test.com`, contextId: ctxId, sendEmail: false,
                        accessProfile: { scopes: [{ allowed_actions: ['records:r'] }] },
                    });
                    expect(invite.userId).toBeTruthy();
                    await tryCleanup('invited user', () => client.identity.deleteUser({ id: invite.userId! }));
                } finally {
                    await tryCleanup('probe key', () => client.auth.revokeScopedKey({ keyId }));
                }
            } finally {
                await tryCleanup('profile', () => client.auth.deleteAccessProfile({ contextId: ctxId, principalId: `usr_${user.id}` }));
                await tryCleanup('user', () => client.identity.deleteUser({ id: user.id! }));
            }
        });

        // member-lifecycle's elevation covers resendInvite too. Resend
        // requires ALL THREE of profiles:c, profiles:r AND profiles:u (each individually
        // satisfiable by the member-lifecycle elevation) — 'c' is retained even though resend
        // creates nothing new, matching createInvite's own requirement exactly rather than a
        // narrower resend-specific set; 'r' covers disclosing the outstanding invitation's state,
        // 'u' covers rotating its token/hash/expiry.
        test('member-lifecycle WITHOUT profiles:u cannot resend an outstanding invite', async () => {
            const email = `${uniqueTag()}@test.com`;
            const invite = await client.auth.createInvite({
                email, contextId: ctxId, sendEmail: false,
                accessProfile: { scopes: [{ allowed_actions: ['records:r'] }] },
            });
            const user = await client.identity.createUser({ body: { externalId: uniqueTag() } });
            try {
                const { scoped, keyId } = await mintCapableKey(
                    ctxId, user.id!, ['profiles:c', 'profiles:r', 'records:r'], ['member-lifecycle']);
                try {
                    await expect(scoped.auth.resendInvite({
                        email, contextId: ctxId, sendEmail: false,
                        accessProfile: { scopes: [{ allowed_actions: ['records:r'] }] },
                    })).rejects.toMatchObject({ statusCode: 403 });
                } finally {
                    await tryCleanup('probe key', () => client.auth.revokeScopedKey({ keyId }));
                }
            } finally {
                await tryCleanup('profile', () => client.auth.deleteAccessProfile({ contextId: ctxId, principalId: `usr_${user.id}` }));
                await tryCleanup('user', () => client.identity.deleteUser({ id: user.id! }));
                await tryCleanup('invited user', () => client.identity.deleteUser({ id: invite.userId! }));
            }
        });

        test('member-lifecycle WITH profiles:c+r+u CAN resend an outstanding invite', async () => {
            const email = `${uniqueTag()}@test.com`;
            const invite = await client.auth.createInvite({
                email, contextId: ctxId, sendEmail: false,
                accessProfile: { scopes: [{ allowed_actions: ['records:r'] }] },
            });
            const user = await client.identity.createUser({ body: { externalId: uniqueTag() } });
            try {
                const { scoped, keyId } = await mintCapableKey(
                    ctxId, user.id!, ['profiles:c', 'profiles:r', 'profiles:u', 'records:r'], ['member-lifecycle']);
                try {
                    const resent = await scoped.auth.resendInvite({
                        email, contextId: ctxId, sendEmail: false,
                        accessProfile: { scopes: [{ allowed_actions: ['records:r'] }] },
                    });
                    // Rotates the token — same invited userId, a fresh token/link.
                    expect(resent.userId).toBe(invite.userId);
                    expect(resent.inviteToken).toBeTruthy();
                    expect(resent.inviteToken).not.toBe(invite.inviteToken);
                } finally {
                    await tryCleanup('probe key', () => client.auth.revokeScopedKey({ keyId }));
                }
            } finally {
                await tryCleanup('profile', () => client.auth.deleteAccessProfile({ contextId: ctxId, principalId: `usr_${user.id}` }));
                await tryCleanup('user', () => client.identity.deleteUser({ id: user.id! }));
                await tryCleanup('invited user', () => client.identity.deleteUser({ id: invite.userId! }));
            }
        });

        test('a QUALIFIED profiles:c:self does NOT satisfy the member-lifecycle elevation (requires a BARE grant)', async () => {
            // The member-lifecycle elevation requires an UNQUALIFIED profiles:c grant (or "*"). A
            // narrowly-qualified form like profiles:c:self must not silently widen into tenant-wide
            // identity creation via this capability. records:r is included so the 403 can only come
            // from the qualifier failing to satisfy the elevation — without it, the pre-existing
            // subset-of-caller rule would refuse this caller regardless of the qualifier, and this
            // test would pass identically whether or not the elevation check even looked at the
            // qualifier.
            const user = await client.identity.createUser({ body: { externalId: uniqueTag() } });
            try {
                const { scoped, keyId } = await mintCapableKey(
                    ctxId, user.id!, ['profiles:c:self', 'records:r'], ['member-lifecycle']);
                try {
                    await expect(scoped.auth.createInvite({
                        email: `${uniqueTag()}@test.com`, contextId: ctxId, sendEmail: false,
                        accessProfile: { scopes: [{ allowed_actions: ['records:r'] }] },
                    })).rejects.toMatchObject({ statusCode: 403 });
                } finally {
                    await tryCleanup('probe key', () => client.auth.revokeScopedKey({ keyId }));
                }
            } finally {
                await tryCleanup('profile', () => client.auth.deleteAccessProfile({ contextId: ctxId, principalId: `usr_${user.id}` }));
                await tryCleanup('user', () => client.identity.deleteUser({ id: user.id! }));
            }
        });

        // Attaching an ALREADY-ACTIVE member to an additional app context via
        // POST /v1/users/invite (re-inviting their same email into a context they're not in yet).
        // Distinct requirement from resendInvite above — the ACTIVE-attach branch mints no token
        // (nothing to mutate), so it needs only a bare elevated profiles:r, not r+u.
        // Reachable without any real external IdP: a target context with NO registered issuer
        // treats an externalSubject that does not look like a real IdP-qualified subject (an
        // ordinary activated smoke user's shape) as compatible, so no issuer registration is
        // needed here.
        test('member-lifecycle WITH bare profiles:r attaches an ACTIVE member to a second context', async () => {
            // Everything from the first write onward is inside the try/finally — creating resources
            // before entering it would leak an app context + orphaned users on a setup-step failure
            // (rate-limit/flakiness). The SUSPENDED-lockout test below follows the same rule.
            let memberUserId: string | undefined;
            let ctxId2: string | undefined;
            const inviters: string[] = [];
            try {
                // Step 1: create + activate a member in ctxId (plain synthetic externalSubject, no
                // '#', so it stays issuer-compatible with any unregistered-issuer context — mirrors
                // issuers-token-exchange.spec.ts's own activation recipe).
                const memberEmail = `${uniqueTag()}@test.com`;
                const invite = await client.auth.createInvite({
                    email: memberEmail, contextId: ctxId, sendEmail: false,
                    accessProfile: { scopes: [{ allowed_actions: ['records:r'] }] },
                });
                memberUserId = invite.userId!;
                await client.identity.updateUser({
                    id: memberUserId,
                    body: {
                        externalId: memberUserId, status: 'ACTIVE', inviteToken: invite.inviteToken!,
                        externalSubject: `smoke-subject-${uniqueTag()}`, emailVerifiedAttestation: true,
                    },
                });

                // Step 2: a second app context the member has no profile in yet.
                ctxId2 = ('capml2' + uniqueTag()).slice(0, 31);
                await client.auth.createAppContext({ body: { contextId: ctxId2, name: 'capabilities spec (attach target)' } });
                const inviterWithoutR = await client.identity.createUser({ body: { externalId: uniqueTag() } });
                inviters.push(inviterWithoutR.id!);
                const inviterWithR = await client.identity.createUser({ body: { externalId: uniqueTag() } });
                inviters.push(inviterWithR.id!);

                // WITHOUT profiles:r: bare profiles:c is enough to even call the endpoint, but the
                // ACTIVE-attach branch's own disclosure gate still 409s.
                const { scoped: withoutR, keyId: keyWithoutR } = await mintCapableKey(
                    ctxId2, inviterWithoutR.id!, ['profiles:c', 'records:r'], ['member-lifecycle']);
                try {
                    await expect(withoutR.auth.createInvite({
                        email: memberEmail, contextId: ctxId2, sendEmail: false,
                        accessProfile: { scopes: [{ allowed_actions: ['records:r'] }] },
                    })).rejects.toMatchObject({ statusCode: 409 });
                } finally {
                    await tryCleanup('probe key (without r)', () => client.auth.revokeScopedKey({ keyId: keyWithoutR }));
                }

                // WITH profiles:c+r: the attach succeeds — 201, the EXISTING member's userId, no email
                // (nothing to accept, the identity is already live).
                const { scoped: withR, keyId: keyWithR } = await mintCapableKey(
                    ctxId2, inviterWithR.id!, ['profiles:c', 'profiles:r', 'records:r'], ['member-lifecycle']);
                try {
                    const attached = await withR.auth.createInvite({
                        email: memberEmail, contextId: ctxId2, sendEmail: false,
                        accessProfile: { scopes: [{ allowed_actions: ['records:r'] }] },
                    });
                    expect(attached.userId).toBe(memberUserId);
                    expect(attached.emailSent).toBe(false);
                } finally {
                    await tryCleanup('probe key (with r)', () => client.auth.revokeScopedKey({ keyId: keyWithR }));
                    await tryCleanup('attached profile', () =>
                        client.auth.deleteAccessProfile({ contextId: ctxId2!, principalId: `usr_${memberUserId}` }));
                }
            } finally {
                for (const id of inviters) {
                    await tryCleanup('inviter profile', () => client.auth.deleteAccessProfile({ contextId: ctxId2!, principalId: `usr_${id}` }));
                    await tryCleanup('inviter user', () => client.identity.deleteUser({ id }));
                }
                if (ctxId2) await tryCleanup('second context', () => client.auth.deleteAppContext({ contextId: ctxId2!, confirm: ctxId2! }));
                if (memberUserId) {
                    await tryCleanup('member profile', () => client.auth.deleteAccessProfile({ contextId: ctxId, principalId: `usr_${memberUserId}` }));
                    await tryCleanup('member user', () => client.identity.deleteUser({ id: memberUserId! }));
                }
            }
        });

        // SUSPENDED is a deliberate, unconditional lockout — the design explicitly does NOT
        // auto-reactivate a suspended identity into a new context as a side effect of an unrelated
        // invite, even for a caller holding every grant the ACTIVE-attach case above needs. This is
        // the one branch of the documented ACTIVE/PENDING/SUSPENDED dispatch table that must never
        // unlock — the highest-value case to keep smoke-verified precisely because a regression here
        // would be a live lockout bypass, not just an over-restriction.
        test('member-lifecycle CANNOT attach a SUSPENDED member — 409 regardless of grants held', async () => {
            let memberUserId: string | undefined;
            let ctxId2: string | undefined;
            let inviter: { id?: string } | undefined;
            try {
                const memberEmail = `${uniqueTag()}@test.com`;
                const invite = await client.auth.createInvite({
                    email: memberEmail, contextId: ctxId, sendEmail: false,
                    accessProfile: { scopes: [{ allowed_actions: ['records:r'] }] },
                });
                memberUserId = invite.userId!;
                await client.identity.updateUser({
                    id: memberUserId,
                    body: {
                        externalId: memberUserId, status: 'ACTIVE', inviteToken: invite.inviteToken!,
                        externalSubject: `smoke-subject-${uniqueTag()}`, emailVerifiedAttestation: true,
                    },
                });
                await client.identity.updateUser({ id: memberUserId, body: { externalId: memberUserId, status: 'SUSPENDED' } });

                ctxId2 = ('capml3' + uniqueTag()).slice(0, 31);
                await client.auth.createAppContext({ body: { contextId: ctxId2, name: 'capabilities spec (suspended attach target)' } });
                inviter = await client.identity.createUser({ body: { externalId: uniqueTag() } });

                // Full grant set the ACTIVE case above needed to succeed — proves the 409 comes from
                // the SUSPENDED lockout itself, not from a missing scope.
                const { scoped, keyId } = await mintCapableKey(
                    ctxId2, inviter.id!, ['profiles:c', 'profiles:r', 'profiles:u', 'records:r'], ['member-lifecycle']);
                try {
                    await expect(scoped.auth.createInvite({
                        email: memberEmail, contextId: ctxId2, sendEmail: false,
                        accessProfile: { scopes: [{ allowed_actions: ['records:r'] }] },
                    })).rejects.toMatchObject({ statusCode: 409 });
                } finally {
                    await tryCleanup('probe key', () => client.auth.revokeScopedKey({ keyId }));
                }
            } finally {
                if (inviter?.id) {
                    await tryCleanup('inviter profile', () => client.auth.deleteAccessProfile({ contextId: ctxId2!, principalId: `usr_${inviter!.id}` }));
                    await tryCleanup('inviter user', () => client.identity.deleteUser({ id: inviter!.id! }));
                }
                if (ctxId2) await tryCleanup('second context', () => client.auth.deleteAppContext({ contextId: ctxId2!, confirm: ctxId2! }));
                if (memberUserId) {
                    await tryCleanup('member profile', () => client.auth.deleteAccessProfile({ contextId: ctxId, principalId: `usr_${memberUserId}` }));
                    await tryCleanup('member user', () => client.identity.deleteUser({ id: memberUserId! }));
                }
            }
        });

        // A DIFFERENT code path from resendInvite above: createInvite itself, when the invited email
        // already has a PENDING invitation ELSEWHERE in the tenant, attaches the new context's access
        // to that same outstanding invitation and rotates its token — same requirement (profiles:r+u
        // together) as an ordinary resend, but reached through POST /v1/users/invite, not
        // /invite/resend. A prior commit's message claimed this was "already covered" by the
        // resendInvite tests above — verified false: resendInvite only ever exercises the explicit
        // /resend endpoint against a SAME-context PENDING row, never createInvite's own PENDING branch.
        test('member-lifecycle WITH profiles:c+r+u attaches a PENDING member (via createInvite) to a second context', async () => {
            let memberUserId: string | undefined;
            let originalInviteToken: string | undefined;
            let ctxId2: string | undefined;
            const inviters: string[] = [];
            try {
                const memberEmail = `${uniqueTag()}@test.com`;
                const invite = await client.auth.createInvite({
                    email: memberEmail, contextId: ctxId, sendEmail: false,
                    accessProfile: { scopes: [{ allowed_actions: ['records:r'] }] },
                });
                memberUserId = invite.userId!;
                originalInviteToken = invite.inviteToken!;
                // Left PENDING deliberately — never activated.

                ctxId2 = ('capml4' + uniqueTag()).slice(0, 31);
                await client.auth.createAppContext({ body: { contextId: ctxId2, name: 'capabilities spec (pending attach target)' } });
                const inviterWithoutU = await client.identity.createUser({ body: { externalId: uniqueTag() } });
                inviters.push(inviterWithoutU.id!);
                const inviterWithU = await client.identity.createUser({ body: { externalId: uniqueTag() } });
                inviters.push(inviterWithU.id!);

                // WITHOUT profiles:u: same requirement as the explicit resend endpoint — bare
                // profiles:c+r is not enough, since attaching a PENDING row also rotates its token.
                const { scoped: withoutU, keyId: keyWithoutU } = await mintCapableKey(
                    ctxId2, inviterWithoutU.id!, ['profiles:c', 'profiles:r', 'records:r'], ['member-lifecycle']);
                try {
                    await expect(withoutU.auth.createInvite({
                        email: memberEmail, contextId: ctxId2, sendEmail: false,
                        accessProfile: { scopes: [{ allowed_actions: ['records:r'] }] },
                    })).rejects.toMatchObject({ statusCode: 409 });
                } finally {
                    await tryCleanup('probe key (without u)', () => client.auth.revokeScopedKey({ keyId: keyWithoutU }));
                }

                // WITH profiles:c+r+u: attaches AND rotates — same userId, a fresh token, still
                // PENDING (nothing to accept yet, sendEmail:false here too).
                const { scoped: withU, keyId: keyWithU } = await mintCapableKey(
                    ctxId2, inviterWithU.id!, ['profiles:c', 'profiles:r', 'profiles:u', 'records:r'], ['member-lifecycle']);
                try {
                    const attached = await withU.auth.createInvite({
                        email: memberEmail, contextId: ctxId2, sendEmail: false,
                        accessProfile: { scopes: [{ allowed_actions: ['records:r'] }] },
                    });
                    expect(attached.userId).toBe(memberUserId);
                    expect(attached.inviteToken).toBeTruthy();
                    expect(attached.inviteToken).not.toBe(originalInviteToken);
                } finally {
                    await tryCleanup('probe key (with u)', () => client.auth.revokeScopedKey({ keyId: keyWithU }));
                    await tryCleanup('attached profile', () =>
                        client.auth.deleteAccessProfile({ contextId: ctxId2!, principalId: `usr_${memberUserId}` }));
                }
            } finally {
                for (const id of inviters) {
                    await tryCleanup('inviter profile', () => client.auth.deleteAccessProfile({ contextId: ctxId2!, principalId: `usr_${id}` }));
                    await tryCleanup('inviter user', () => client.identity.deleteUser({ id }));
                }
                if (ctxId2) await tryCleanup('second context', () => client.auth.deleteAppContext({ contextId: ctxId2!, confirm: ctxId2! }));
                if (memberUserId) {
                    await tryCleanup('member profile', () => client.auth.deleteAccessProfile({ contextId: ctxId, principalId: `usr_${memberUserId}` }));
                    await tryCleanup('member user', () => client.identity.deleteUser({ id: memberUserId! }));
                }
            }
        });
    });

    // -----------------------------------------------------------------------
    // delegate-mint — POST /v1/admin/keys/scoped bound to a DIFFERENT principal
    // -----------------------------------------------------------------------

    describe('delegate-mint', () => {
        // Fresh principal per test — see the member-lifecycle describe block's comment.
        test('keys:c alone can mint a scoped key bound to its OWN principal (no capability needed)', async () => {
            const user = await client.identity.createUser({ body: { externalId: uniqueTag() } });
            try {
                const { scoped, keyId } = await mintCapableKey(ctxId, user.id!, ['keys:c'], undefined);
                const selfMinted = await scoped.auth.createScopedKey({
                    keyName: 'self-' + uniqueTag(),
                    tenantId: process.env.VECTROS_LIVE_TENANT_ID!,
                    contextId: ctxId,
                    userId: user.id!,
                });
                expect(selfMinted.rawKey).toMatch(/^ssk_/);
                await tryCleanup('self-minted key', () => client.auth.revokeScopedKey({ keyId: selfMinted.keyId! }));
                await tryCleanup('probe key', () => client.auth.revokeScopedKey({ keyId }));
            } finally {
                await tryCleanup('profile', () => client.auth.deleteAccessProfile({ contextId: ctxId, principalId: `usr_${user.id}` }));
                await tryCleanup('user', () => client.identity.deleteUser({ id: user.id! }));
            }
        });

        test('keys:c WITHOUT delegate-mint cannot mint a key bound to a DIFFERENT principal', async () => {
            // The caller holds records:r too, matching the target profile's own scope and its
            // positive twin below — so the ONLY difference is the capability. Without this, the
            // pre-existing subset-of-caller rule would refuse a keys:c-only caller from minting a
            // key bound to a records:r-holding profile regardless of delegate-mint, and this test
            // would pass identically whether or not delegate-mint is enforced at all.
            const user = await client.identity.createUser({ body: { externalId: uniqueTag() } });
            const other = await client.identity.createUser({ body: { externalId: uniqueTag() } });
            await client.auth.createAccessProfile({
                contextId: ctxId,
                body: { principalId: `usr_${other.id}`, scopes: [{ allowed_actions: ['records:r'] }] },
            });
            try {
                const { scoped, keyId } = await mintCapableKey(ctxId, user.id!, ['keys:c', 'records:r'], undefined);
                try {
                    await expect(scoped.auth.createScopedKey({
                        keyName: 'delegate-' + uniqueTag(),
                        tenantId: process.env.VECTROS_LIVE_TENANT_ID!,
                        contextId: ctxId,
                        userId: other.id!,
                    })).rejects.toMatchObject({ statusCode: 403 });
                } finally {
                    await tryCleanup('probe key', () => client.auth.revokeScopedKey({ keyId }));
                }
            } finally {
                await tryCleanup('profile', () => client.auth.deleteAccessProfile({ contextId: ctxId, principalId: `usr_${user.id}` }));
                await tryCleanup('user', () => client.identity.deleteUser({ id: user.id! }));
                await tryCleanup('other profile', () =>
                    client.auth.deleteAccessProfile({ contextId: ctxId, principalId: `usr_${other.id}` }));
                await tryCleanup('other user', () => client.identity.deleteUser({ id: other.id! }));
            }
        });

        test('keys:c WITH delegate-mint CAN mint a key bound to a DIFFERENT principal', async () => {
            // delegate-mint only relaxes WHO the credential may be bound to, never WHAT it may do —
            // see the file-top comment. The caller must independently hold a scope that's already a
            // superset of the delegate target's profile — same "records:r" the target profile
            // carries below.
            const user = await client.identity.createUser({ body: { externalId: uniqueTag() } });
            const other = await client.identity.createUser({ body: { externalId: uniqueTag() } });
            await client.auth.createAccessProfile({
                contextId: ctxId,
                body: { principalId: `usr_${other.id}`, scopes: [{ allowed_actions: ['records:r'] }] },
            });
            let delegatedKeyId: string | undefined;
            let delegatorKeyId: string | undefined;
            try {
                const { scoped, keyId } = await mintCapableKey(
                    ctxId, user.id!, ['keys:c', 'records:r'], ['delegate-mint']);
                delegatorKeyId = keyId;
                const delegated = await scoped.auth.createScopedKey({
                    keyName: 'delegate-ok-' + uniqueTag(),
                    tenantId: process.env.VECTROS_LIVE_TENANT_ID!,
                    contextId: ctxId,
                    userId: other.id!,
                });
                delegatedKeyId = delegated.keyId;
                expect(delegated.rawKey).toMatch(/^ssk_/);
            } finally {
                if (delegatedKeyId) await tryCleanup('delegated key', () =>
                    client.auth.revokeScopedKey({ keyId: delegatedKeyId! }));
                if (delegatorKeyId) await tryCleanup('probe key', () =>
                    client.auth.revokeScopedKey({ keyId: delegatorKeyId! }));
                await tryCleanup('profile', () => client.auth.deleteAccessProfile({ contextId: ctxId, principalId: `usr_${user.id}` }));
                await tryCleanup('user', () => client.identity.deleteUser({ id: user.id! }));
                await tryCleanup('other profile', () =>
                    client.auth.deleteAccessProfile({ contextId: ctxId, principalId: `usr_${other.id}` }));
                await tryCleanup('other user', () => client.identity.deleteUser({ id: other.id! }));
            }
        });

        test('a key keeps its delegation record when its holder replaces it, and the record grows by one with each delegation, up to three', async () => {
            // The key response does not show the record, so its length is read off the documented limit: each key below is made by the
            // one before it. Lengths: first 1 (made by the root key), second 2, its replacement 2, third 3, its replacement 3 — and that
            // last key cannot make one for somebody else (400), while it can still replace itself.
            const users: { id: string }[] = [];
            const keyIds: string[] = [];
            const actions = ['keys:c', 'records:r'];
            const mint = async (by: VectrosClient, userId: string) => {
                const key = await by.auth.createScopedKey({
                    keyName: 'chain-' + uniqueTag(),
                    tenantId: process.env.VECTROS_LIVE_TENANT_ID!,
                    contextId: ctxId,
                    userId,
                });
                keyIds.push(key.keyId!);
                return new VectrosClient({ token: key.rawKey!, environment: process.env.VECTROS_API_BASE_URL!, fetch: rateLimitAwareFetch, maxRetries: 0 });
            };
            try {
                for (let i = 0; i < 4; i++) {
                    const user = await client.identity.createUser({ body: { externalId: uniqueTag() } });
                    users.push({ id: user.id! });
                    await client.auth.createAccessProfile({
                        contextId: ctxId,
                        body: { principalId: `usr_${user.id}`, scopes: [{ allowed_actions: actions, granted_capabilities: ['delegate-mint'] }] },
                    });
                }
                const first = await mint(client, users[0].id);
                const second = await mint(await mint(first, users[1].id), users[1].id);
                const third = await mint(await mint(second, users[2].id), users[2].id);
                await expect(mint(third, users[3].id)).rejects.toMatchObject({ statusCode: 400 });
                await mint(third, users[2].id);
            } finally {
                for (const keyId of keyIds) await tryCleanup('key', () => client.auth.revokeScopedKey({ keyId }));
                for (const u of users) {
                    await tryCleanup('profile', () => client.auth.deleteAccessProfile({ contextId: ctxId, principalId: `usr_${u.id}` }));
                    await tryCleanup('user', () => client.identity.deleteUser({ id: u.id }));
                }
            }
        });
    });

    // -----------------------------------------------------------------------
    // delegate-principal-stamp — a CREATE may stamp a userId
    // belonging to someone else in the tenant, once the SAME clause that
    // authorizes the write also explicitly names `userId` in its own
    // data_scope. Unlike delegate-mint/forensic-read/context-directory-read,
    // its reach is bounded by the record type + app context the clause
    // already confines the write to, not tenant-wide.
    // -----------------------------------------------------------------------

    describe('delegate-principal-stamp', () => {
        // mintCapableKey has no data_scope param — this capability's necessity
        // condition requires the write-authorizing clause to
        // independently admit `userId`, so these tests author the profile
        // directly rather than through the shared helper. `admitsUserId`
        // toggles the data_scope half independently of the capability half, so
        // callers can probe either side of the necessity-not-sufficiency pair
        // on its own.
        async function mintStampKey(
            ctxId: string, callerUserId: string, grantedCapabilities?: string[], admitsUserId = true,
        ): Promise<{ scoped: VectrosClient; keyId: string }> {
            const principalId = `usr_${callerUserId}`;
            await client.auth.createAccessProfile({
                contextId: ctxId,
                upsert: true,
                body: {
                    principalId,
                    scopes: [{
                        allowed_actions: ['records:c', 'records:r', 'records:u', 'schemas:c', 'schemas:r'],
                        ...(admitsUserId
                            ? { data_scope: { userId: ['${{ any }}'] } as unknown as Vectros.ScopeClause['data_scope'] }
                            : {}),
                        granted_capabilities: grantedCapabilities,
                    }],
                },
            });
            const key = await client.auth.createScopedKey({
                keyName: 'stamp-' + uniqueTag(), tenantId: process.env.VECTROS_LIVE_TENANT_ID!,
                contextId: ctxId, userId: callerUserId,
            });
            return {
                scoped: new VectrosClient({ token: key.rawKey!, environment: process.env.VECTROS_API_BASE_URL!, fetch: rateLimitAwareFetch, maxRetries: 0 }),
                keyId: key.keyId!,
            };
        }

        // The FIRST schema under a typeName must be created by a root/unscoped credential with no
        // ownership (schema-lineage.spec.ts's own rule) — it becomes the lineage's shared base. A
        // root create with no context binding lands in RESERVED_DEFAULT though, unreachable from a
        // credential confined to ctxId; an ownerless token MINTED confined to ctxId (no userId) is
        // both unowned AND correctly bound — same pattern erasure-requests.spec.ts uses to seed its
        // own first-of-type schema.
        async function createOwnerlessSchemaIn(ctxId: string, typeName: string): Promise<string> {
            const bootstrap = (await client.auth.mintToken({
                contextId: ctxId, scope: { allowedActions: ['schemas:c', 'schemas:r'] },
            })) as MintedToken;
            const ownerlessApi = getScopedClient(bootstrap.token);
            const schema = await ownerlessApi.schemas.createSchema({ body: {
                typeName, displayName: 'Stamp Probe', indexMode: 'NONE', allowedSurfaces: ['record'],
            } });
            return schema.id!;
        }

        test('userId:any in data_scope alone, WITHOUT the capability, still 403s a foreign-userId create', async () => {
            // The clause names userId, satisfying the "must be explicit" half, but the capability is the OTHER half of the
            // necessity-not-sufficiency pair — data_scope admission alone never bypasses the separate
            // bearer/identity ownership check.
            const caller = await client.identity.createUser({ body: { externalId: uniqueTag() } });
            const target = await client.identity.createUser({ body: { externalId: uniqueTag() } });
            const recordType = `smoke_stamp_${uniqueTag()}`;
            let keyId: string | undefined;
            let schemaId: string | undefined;
            try {
                const { scoped, keyId: kid } = await mintStampKey(ctxId, caller.id!, undefined);
                keyId = kid;
                schemaId = await createOwnerlessSchemaIn(ctxId, recordType);
                await expect(scoped.records.createRecord({
                    body: { typeName: recordType, schemaId, userId: target.id },
                })).rejects.toMatchObject({ statusCode: 403 });
            } finally {
                if (schemaId) await tryCleanup('schema', () => client.schemas.deleteSchema({ id: schemaId! }));
                if (keyId) await tryCleanup('probe key', () => client.auth.revokeScopedKey({ keyId: keyId! }));
                await tryCleanup('caller profile', () => client.auth.deleteAccessProfile({ contextId: ctxId, principalId: `usr_${caller.id}` }));
                await tryCleanup('caller user', () => client.identity.deleteUser({ id: caller.id! }));
                await tryCleanup('target user', () => client.identity.deleteUser({ id: target.id! }));
            }
        });

        test('userId:any in data_scope WITH the capability CAN stamp a foreign userId on create', async () => {
            const caller = await client.identity.createUser({ body: { externalId: uniqueTag() } });
            const target = await client.identity.createUser({ body: { externalId: uniqueTag() } });
            const recordType = `smoke_stamp_${uniqueTag()}`;
            let keyId: string | undefined;
            let schemaId: string | undefined;
            let recordId: string | undefined;
            try {
                const { scoped, keyId: kid } = await mintStampKey(ctxId, caller.id!, ['delegate-principal-stamp']);
                keyId = kid;
                schemaId = await createOwnerlessSchemaIn(ctxId, recordType);
                const created = await scoped.records.createRecord({
                    body: { typeName: recordType, schemaId, userId: target.id },
                });
                recordId = created.id!;
                // The stamped ownership is the real, functional effect — read it back via root
                // rather than trusting the create response alone.
                const loaded = await client.records.getRecord({ id: recordId });
                expect(loaded.userId).toBe(target.id);
            } finally {
                if (recordId) await tryCleanup('stamped record', () => client.records.deleteRecord({ id: recordId! }));
                if (schemaId) await tryCleanup('schema', () => client.schemas.deleteSchema({ id: schemaId! }));
                if (keyId) await tryCleanup('probe key', () => client.auth.revokeScopedKey({ keyId: keyId! }));
                await tryCleanup('caller profile', () => client.auth.deleteAccessProfile({ contextId: ctxId, principalId: `usr_${caller.id}` }));
                await tryCleanup('caller user', () => client.identity.deleteUser({ id: caller.id! }));
                await tryCleanup('target user', () => client.identity.deleteUser({ id: target.id! }));
            }
        });

        // The OTHER half of necessity-not-sufficiency: the capability alone, with a clause that does
        // NOT explicitly admit `userId`, still denies — "absent means absent," not a wildcard the
        // capability implicitly widens.
        test('the capability alone, WITHOUT userId admitted in data_scope, still denies a foreign-userId create', async () => {
            // 400, not 403 — verified live. The capability bypasses the identity-conflict check
            // that would otherwise 403 a foreign userId, so the write reaches a SEPARATE
            // placement check: the caller's clause genuinely ALLOWS the records:c action (the
            // action itself is not refused), but no clause covers the resulting userId dimension,
            // which is reported as a validation error (400), not an access-denied error (403) —
            // "the action was authorized, the placement wasn't" is a different failure shape from
            // "action refused outright."
            const caller = await client.identity.createUser({ body: { externalId: uniqueTag() } });
            const target = await client.identity.createUser({ body: { externalId: uniqueTag() } });
            const recordType = `smoke_stamp_${uniqueTag()}`;
            let keyId: string | undefined;
            let schemaId: string | undefined;
            try {
                const { scoped, keyId: kid } = await mintStampKey(
                    ctxId, caller.id!, ['delegate-principal-stamp'], /* admitsUserId */ false);
                keyId = kid;
                schemaId = await createOwnerlessSchemaIn(ctxId, recordType);
                await expect(scoped.records.createRecord({
                    body: { typeName: recordType, schemaId, userId: target.id },
                })).rejects.toMatchObject({
                    statusCode: 400,
                    // Pins the failure to the placement/coverage path specifically, not just any
                    // 400 — the message names the uncovered dimension.
                    message: expect.stringContaining('userId'),
                });
            } finally {
                if (schemaId) await tryCleanup('schema', () => client.schemas.deleteSchema({ id: schemaId! }));
                if (keyId) await tryCleanup('probe key', () => client.auth.revokeScopedKey({ keyId: keyId! }));
                await tryCleanup('caller profile', () => client.auth.deleteAccessProfile({ contextId: ctxId, principalId: `usr_${caller.id}` }));
                await tryCleanup('caller user', () => client.identity.deleteUser({ id: caller.id! }));
                await tryCleanup('target user', () => client.identity.deleteUser({ id: target.id! }));
            }
        });

        // The capability applies on CREATE only. An UPDATE can never reassign userId, with or
        // without it.
        test('the capability does NOT extend to UPDATE — reassigning userId on an existing record still 403s', async () => {
            const caller = await client.identity.createUser({ body: { externalId: uniqueTag() } });
            const target = await client.identity.createUser({ body: { externalId: uniqueTag() } });
            const another = await client.identity.createUser({ body: { externalId: uniqueTag() } });
            const recordType = `smoke_stamp_${uniqueTag()}`;
            let keyId: string | undefined;
            let schemaId: string | undefined;
            let recordId: string | undefined;
            try {
                const { scoped, keyId: kid } = await mintStampKey(ctxId, caller.id!, ['delegate-principal-stamp']);
                keyId = kid;
                schemaId = await createOwnerlessSchemaIn(ctxId, recordType);
                const created = await scoped.records.createRecord({
                    body: { typeName: recordType, schemaId, userId: target.id },
                });
                recordId = created.id!;
                await expect(scoped.records.updateRecord({
                    id: recordId, body: { typeName: recordType, schemaId, userId: another.id },
                })).rejects.toMatchObject({ statusCode: 403 });
            } finally {
                if (recordId) await tryCleanup('stamped record', () => client.records.deleteRecord({ id: recordId! }));
                if (schemaId) await tryCleanup('schema', () => client.schemas.deleteSchema({ id: schemaId! }));
                if (keyId) await tryCleanup('probe key', () => client.auth.revokeScopedKey({ keyId: keyId! }));
                await tryCleanup('caller profile', () => client.auth.deleteAccessProfile({ contextId: ctxId, principalId: `usr_${caller.id}` }));
                await tryCleanup('caller user', () => client.identity.deleteUser({ id: caller.id! }));
                await tryCleanup('target user', () => client.identity.deleteUser({ id: target.id! }));
                await tryCleanup('another user', () => client.identity.deleteUser({ id: another.id! }));
            }
        });

        // Token-level, not clause-scoped: the capability on ONE clause and the admitting userId
        // data_scope on a SEPARATE clause of the SAME token still admits — proves capability
        // checks union across every clause on the token rather than requiring the capability to
        // sit on the same clause as the write it unblocks.
        test('the capability on one clause + admitting data_scope on a DIFFERENT clause still admits', async () => {
            const caller = await client.identity.createUser({ body: { externalId: uniqueTag() } });
            const target = await client.identity.createUser({ body: { externalId: uniqueTag() } });
            const recordType = `smoke_stamp_${uniqueTag()}`;
            const principalId = `usr_${caller.id}`;
            let keyId: string | undefined;
            let schemaId: string | undefined;
            let recordId: string | undefined;
            try {
                await client.auth.createAccessProfile({
                    contextId: ctxId,
                    upsert: true,
                    body: {
                        principalId,
                        scopes: [
                            // Clause A: carries the capability, no data_scope at all — irrelevant to
                            // this specific write's own admission.
                            { allowed_actions: ['schemas:r'], granted_capabilities: ['delegate-principal-stamp'] },
                            // Clause B: admits the write + the foreign userId, carries no capability
                            // of its own.
                            {
                                allowed_actions: ['records:c', 'records:r', 'schemas:c'],
                                data_scope: { userId: ['${{ any }}'] } as unknown as Vectros.ScopeClause['data_scope'],
                            },
                        ],
                    },
                });
                const key = await client.auth.createScopedKey({
                    keyName: 'stamp-split-' + uniqueTag(), tenantId: process.env.VECTROS_LIVE_TENANT_ID!,
                    contextId: ctxId, userId: caller.id!,
                });
                keyId = key.keyId!;
                const scoped = new VectrosClient({
                    token: key.rawKey!, environment: process.env.VECTROS_API_BASE_URL!,
                    fetch: rateLimitAwareFetch, maxRetries: 0,
                });
                schemaId = await createOwnerlessSchemaIn(ctxId, recordType);
                const created = await scoped.records.createRecord({
                    body: { typeName: recordType, schemaId, userId: target.id },
                });
                recordId = created.id!;
                const loaded = await client.records.getRecord({ id: recordId });
                expect(loaded.userId).toBe(target.id);
            } finally {
                if (recordId) await tryCleanup('stamped record', () => client.records.deleteRecord({ id: recordId! }));
                if (schemaId) await tryCleanup('schema', () => client.schemas.deleteSchema({ id: schemaId! }));
                if (keyId) await tryCleanup('probe key', () => client.auth.revokeScopedKey({ keyId: keyId! }));
                await tryCleanup('caller profile', () => client.auth.deleteAccessProfile({ contextId: ctxId, principalId }));
                await tryCleanup('caller user', () => client.identity.deleteUser({ id: caller.id! }));
                await tryCleanup('target user', () => client.identity.deleteUser({ id: target.id! }));
            }
        });
    });

    // -----------------------------------------------------------------------
    // forensic-read — GET /v1/admin/access-log's callerKeyId (tenant-wide,
    // cross-context) forensic axis
    // -----------------------------------------------------------------------

    describe('forensic-read', () => {
        // Fresh principal per test — see the member-lifecycle describe block's comment.
        test('access-log:r alone cannot query the tenant-wide callerKeyId (forensic) axis', async () => {
            const user = await client.identity.createUser({ body: { externalId: uniqueTag() } });
            try {
                const { scoped, keyId } = await mintCapableKey(ctxId, user.id!, ['access-log:r'], undefined);
                try {
                    await expect(scoped.auth.getAccessLog({ callerKeyId: keyId, limit: 5 }))
                        .rejects.toMatchObject({ statusCode: 403 });
                } finally {
                    await tryCleanup('probe key', () => client.auth.revokeScopedKey({ keyId }));
                }
            } finally {
                await tryCleanup('profile', () => client.auth.deleteAccessProfile({ contextId: ctxId, principalId: `usr_${user.id}` }));
                await tryCleanup('user', () => client.identity.deleteUser({ id: user.id! }));
            }
        });

        test('access-log:r + forensic-read CAN query the tenant-wide callerKeyId (forensic) axis', async () => {
            const user = await client.identity.createUser({ body: { externalId: uniqueTag() } });
            try {
                const { scoped, keyId } = await mintCapableKey(ctxId, user.id!, ['access-log:r'], ['forensic-read']);
                try {
                    // No assertion on row CONTENT — the gate is what's under test (the query is
                    // allowed through at all), same shape as this endpoint's plain-403 test elsewhere
                    // in the suite; rows may legitimately be empty on a fresh probe key.
                    const page = await scoped.auth.getAccessLog({ callerKeyId: keyId, limit: 5 });
                    expect(Array.isArray(page.data)).toBe(true);
                } finally {
                    await tryCleanup('probe key', () => client.auth.revokeScopedKey({ keyId }));
                }
            } finally {
                await tryCleanup('profile', () => client.auth.deleteAccessProfile({ contextId: ctxId, principalId: `usr_${user.id}` }));
                await tryCleanup('user', () => client.identity.deleteUser({ id: user.id! }));
            }
        });
    });

    // -----------------------------------------------------------------------
    // accounting-of-disclosures — GET /v1/admin/access-log's per-disclosure
    // `subjects[]` array: a disclosed row reports EVERY ownership dimension it
    // carries (not a single winner), and the accounting query answers on ANY
    // of them.
    // -----------------------------------------------------------------------

    describe('accounting-of-disclosures', () => {
        interface DisclosureSubject { type: string; id: string; }
        interface DisclosureRow {
            id: string;
            subjects?: DisclosureSubject[];
            action?: string;
            resourceType?: string;
            resourceId?: string;
        }
        interface DisclosurePage { data: DisclosureRow[]; }

        test('a read of a row owned in TWO dimensions reports both subjects, and is found by querying EITHER one', async () => {
            const recordType = `smoke_disclosure_${uniqueTag()}`;
            const user = await client.identity.createUser({ body: { externalId: uniqueTag() } });
            const org = await client.identity.createEntity({ namespace: 'org', body: {
                externalId: uniqueTag(), name: 'Disclosure Org',
            } });
            let schemaId: string | undefined;
            let recordId: string | undefined;
            try {
                // Read-access logging is opt-in per schema — enable it here so the read below
                // actually writes a row.
                const schema = await client.schemas.createSchema({ body: {
                    typeName: recordType, displayName: 'Disclosure Probe', indexMode: 'NONE',
                    allowedSurfaces: ['record'], capabilities: { readAccessLog: true },
                } });
                schemaId = schema.id!;
                const record = await client.records.createRecord({ body: {
                    typeName: recordType, schemaId, userId: user.id, scopes: [`org:${org.id}`],
                } });
                recordId = record.id!;

                // A single governed read discloses BOTH ownership dimensions at once.
                await client.records.getRecord({ id: recordId });

                const fixedRecordId = recordId!;
                const row = await pollUntil<DisclosureRow>('disclosure row queryable by the user subject', async () => {
                    const page = (await client.auth.getAccessLog({
                        subjectType: 'user', subjectId: user.id!, contextId: 'default',
                        resourceId: fixedRecordId, limit: 10,
                    })) as unknown as DisclosurePage;
                    return page.data.find((r) => r.resourceId === fixedRecordId);
                }, 30_000, 2_000);

                const subjectKinds = (row.subjects ?? []).map((s) => `${s.type}:${s.id}`);
                expect(subjectKinds).toContain(`user:${user.id}`);
                expect(subjectKinds).toContain(`org:${org.id}`);

                // The SAME disclosure must be found by querying the OTHER ownership dimension too.
                const byOrg = (await client.auth.getAccessLog({
                    subjectType: 'org', subjectId: org.id!, contextId: 'default',
                    resourceId: fixedRecordId, limit: 10,
                })) as unknown as DisclosurePage;
                const rowByOrg = byOrg.data.find((r) => r.resourceId === fixedRecordId);
                expect(rowByOrg).toBeDefined();
                expect(rowByOrg!.id).toBe(row.id);
            } finally {
                if (recordId) await tryCleanup('disclosure record', () => client.records.deleteRecord({ id: recordId! }));
                if (schemaId) await tryCleanup('disclosure schema', () => client.schemas.deleteSchema({ id: schemaId! }));
                await tryCleanup('disclosure user', () => client.identity.deleteUser({ id: user.id! }));
                await tryCleanup('disclosure org', () => client.identity.deleteEntity({ namespace: 'org', id: org.id! }));
            }
        });

        test('POST /v1/documents/{id}/ask is now recorded in the read-access log', async () => {
            const docSchema = await client.schemas.createSchema({ body: {
                typeName: `smoke_askdisclosure_${uniqueTag()}`.replace(/-/g, '_'),
                displayName: 'Ask Disclosure Probe', indexMode: 'NONE',
                allowedSurfaces: ['document'], capabilities: { readAccessLog: true },
            } });
            let docId: string | undefined;
            try {
                const doc = await client.documents.ingestDocument({ body: {
                    title: 'Ask disclosure doc ' + uniqueTag(),
                    text: 'ACE inhibitors are a first-line treatment for hypertension.',
                    indexMode: 'HYBRID',
                    schemaId: docSchema.id!,
                } });
                docId = doc.id!;
                const fixedDocId = docId!;
                await pollUntilIndexed(fixedDocId, 'document');

                // Like the equivalent /v1/rag retrieval, this call must leave an access-log row
                // under this document's resourceId, distinguishable by its `action`.
                const stream = await client.inference.documentAsk({
                    id: fixedDocId, prompt: 'What drug class does this describe?', maxTokens: 32,
                });
                await collectStream(stream);

                const row = await pollUntil<DisclosureRow>('ask disclosure row queryable by resourceId', async () => {
                    const page = (await client.auth.getAccessLog({
                        // This axis requires resourceType AND resourceId TOGETHER --
                        // resourceId alone matches nothing, no matter how long you poll.
                        resourceType: 'document', resourceId: fixedDocId, contextId: 'default', limit: 10,
                    })) as unknown as DisclosurePage;
                    return page.data.find((r) => r.resourceId === fixedDocId && r.action === 'rag');
                }, 30_000, 2_000);

                expect(row.resourceType).toBe('document');
            } finally {
                if (docId) {
                    await tryCleanup('ask disclosure doc', () => client.documents.deleteDocument({ id: docId! }));
                    await sleep(2_000); // let the doc↔schema unbind propagate before deleting the schema
                }
                await tryCleanup('ask disclosure schema', () => client.schemas.deleteSchema({ id: docSchema.id! }));
            }
        });
    });

    // -----------------------------------------------------------------------
    // readAccessLogDefault — AppContextResponse's read-access-logging
    // coverage-signal field: whether PHI read-access logging is on by default
    // for a context (a schema's own capability flag still overrides it).
    // -----------------------------------------------------------------------

    describe('readAccessLogDefault', () => {
        test('a context created without the field reports null (no context default)', async () => {
            const ctx = ('capr' + uniqueTag()).slice(0, 31);
            const created = await client.auth.createAppContext({
                body: { contextId: ctx, name: 'readAccessLogDefault probe' },
            });
            try {
                // The create omits the field, so the new context reports null (no context default set):
                // an omitted field is left unset, not defaulted to false.
                expect(created.readAccessLogDefault ?? null).toBeNull();
                const fetched = await client.auth.getAppContext({ contextId: ctx });
                expect(fetched.readAccessLogDefault ?? null).toBeNull();
            } finally {
                await tryCleanup('readAccessLogDefault context', () => client.auth.deleteAppContext({ contextId: ctx, confirm: ctx }));
            }
        });

        test('an update sets it and it reads back; an update that omits it leaves it alone; false is stored, not "unset"', async () => {
            const ctx = ('capr' + uniqueTag()).slice(0, 31);
            await client.auth.createAppContext({
                body: { contextId: ctx, name: 'readAccessLogDefault setter probe' },
            });
            try {
                // SET: the update response AND a fresh read both carry the new value. Reading it back
                // through a second call is what separates "the server stored it" from "the server
                // echoed the request".
                const on = await client.auth.updateAppContext({
                    contextId: ctx, body: { contextId: ctx, name: 'setter probe', readAccessLogDefault: true },
                });
                expect(on.readAccessLogDefault).toBe(true);
                expect((await client.auth.getAppContext({ contextId: ctx })).readAccessLogDefault).toBe(true);

                // PARTIAL UPDATE: a call that omits the field must not reset it (the SDK's request type requires
                // `name` on every update, so the omission under test is this field, not the name). Without this, the cell
                // above would pass against an implementation that overwrites the field on every update.
                const renamed = await client.auth.updateAppContext({
                    contextId: ctx, body: { contextId: ctx, name: 'renamed while the default is on' },
                });
                expect(renamed.name).toBe('renamed while the default is on');
                expect(renamed.readAccessLogDefault).toBe(true);

                // TURN IT OFF: an explicit false is a real, stored value, distinct from the null a new
                // context reports. (The field is only ever moved between true and false: an update that
                // omits it, or sends null, keeps the current value, so there is no way to send it back
                // to null.) Strict `false`, not merely falsy.
                const off = await client.auth.updateAppContext({
                    contextId: ctx, body: { contextId: ctx, name: 'setter probe', readAccessLogDefault: false },
                });
                expect(off.readAccessLogDefault).toBe(false);
                expect((await client.auth.getAppContext({ contextId: ctx })).readAccessLogDefault).toBe(false);

                // ...and it stays false across a further update that omits it.
                const again = await client.auth.updateAppContext({
                    contextId: ctx, body: { contextId: ctx, name: 'setter probe', description: 'still off' },
                });
                expect(again.readAccessLogDefault).toBe(false);
            } finally {
                await tryCleanup('readAccessLogDefault setter context', () => client.auth.deleteAppContext({ contextId: ctx, confirm: ctx }));
            }
        });
    });

    // -----------------------------------------------------------------------
    // context-directory-read — GET /v1/principals/{id}/profiles's cross-
    // context reach for a principal OTHER than the caller's own
    // -----------------------------------------------------------------------

    describe('context-directory-read', () => {
        // Fresh CALLER principal per test — see the member-lifecycle describe block's comment.
        // (`other`, the principal being LOOKED UP, was always per-test already; it isn't the ref
        // this cache keys the capability grant on.)
        test("profiles:r alone sees another principal's profile in the caller's OWN context only", async () => {
            const caller = await client.identity.createUser({ body: { externalId: uniqueTag() } });
            const ctxB = ('capb' + uniqueTag()).slice(0, 31);
            await client.auth.createAppContext({ body: { contextId: ctxB, name: 'context-directory-read B' } });
            const other = await client.identity.createUser({ body: { externalId: uniqueTag() } });
            await client.auth.createAccessProfile({
                contextId: ctxId,
                body: { principalId: `usr_${other.id}`, scopes: [{ allowed_actions: ['records:r'] }] },
            });
            await client.auth.createAccessProfile({
                contextId: ctxB,
                body: { principalId: `usr_${other.id}`, scopes: [{ allowed_actions: ['records:r'] }] },
            });
            try {
                const { scoped, keyId } = await mintCapableKey(ctxId, caller.id!, ['profiles:r'], undefined);
                try {
                    const seen = await scoped.auth.listProfilesForPrincipal({ principalId: `usr_${other.id}` });
                    const seenContexts = (seen.data as unknown as { contextId?: string }[]).map((p) => p.contextId);
                    expect(seenContexts).toContain(ctxId);
                    expect(seenContexts).not.toContain(ctxB);
                } finally {
                    await tryCleanup('probe key', () => client.auth.revokeScopedKey({ keyId }));
                }
            } finally {
                await tryCleanup('caller profile', () => client.auth.deleteAccessProfile({ contextId: ctxId, principalId: `usr_${caller.id}` }));
                await tryCleanup('caller user', () => client.identity.deleteUser({ id: caller.id! }));
                await tryCleanup('other profile A', () =>
                    client.auth.deleteAccessProfile({ contextId: ctxId, principalId: `usr_${other.id}` }));
                await tryCleanup('other profile B', () =>
                    client.auth.deleteAccessProfile({ contextId: ctxB, principalId: `usr_${other.id}` }));
                await tryCleanup('other user', () => client.identity.deleteUser({ id: other.id! }));
                await tryCleanup('context B', () => client.auth.deleteAppContext({ contextId: ctxB, confirm: ctxB }));
            }
        });

        test("profiles:r + context-directory-read sees another principal's profile across EVERY context", async () => {
            const caller = await client.identity.createUser({ body: { externalId: uniqueTag() } });
            const ctxB = ('capc' + uniqueTag()).slice(0, 31);
            await client.auth.createAppContext({ body: { contextId: ctxB, name: 'context-directory-read C' } });
            const other = await client.identity.createUser({ body: { externalId: uniqueTag() } });
            await client.auth.createAccessProfile({
                contextId: ctxId,
                body: { principalId: `usr_${other.id}`, scopes: [{ allowed_actions: ['records:r'] }] },
            });
            await client.auth.createAccessProfile({
                contextId: ctxB,
                body: { principalId: `usr_${other.id}`, scopes: [{ allowed_actions: ['records:r'] }] },
            });
            try {
                const { scoped, keyId } = await mintCapableKey(ctxId, caller.id!, ['profiles:r'], ['context-directory-read']);
                try {
                    const seen = await scoped.auth.listProfilesForPrincipal({ principalId: `usr_${other.id}` });
                    const seenContexts = (seen.data as unknown as { contextId?: string }[]).map((p) => p.contextId);
                    expect(seenContexts).toContain(ctxId);
                    expect(seenContexts).toContain(ctxB);
                } finally {
                    await tryCleanup('probe key', () => client.auth.revokeScopedKey({ keyId }));
                }
            } finally {
                await tryCleanup('caller profile', () => client.auth.deleteAccessProfile({ contextId: ctxId, principalId: `usr_${caller.id}` }));
                await tryCleanup('caller user', () => client.identity.deleteUser({ id: caller.id! }));
                await tryCleanup('other profile A', () =>
                    client.auth.deleteAccessProfile({ contextId: ctxId, principalId: `usr_${other.id}` }));
                await tryCleanup('other profile B', () =>
                    client.auth.deleteAccessProfile({ contextId: ctxB, principalId: `usr_${other.id}` }));
                await tryCleanup('other user', () => client.identity.deleteUser({ id: other.id! }));
                await tryCleanup('context B', () => client.auth.deleteAppContext({ contextId: ctxB, confirm: ctxB }));
            }
        });
    });

    // -----------------------------------------------------------------------
    // public-keys — the publishable-key verbs. Not a capability: a control-plane resource gated by the verb alone
    // (c issue, r list, d revoke), confined to the credential's own app context. Exercised here through the same
    // real mint path as the capabilities above. Every key is issued in this file's own fresh context and revoked
    // before the test ends, so no other context's keys are touched.
    // -----------------------------------------------------------------------
    describe('public-keys', () => {
        // The key list is the tenant's keys oldest first, filtered to the caller's context AFTER the page is read, so pages can be
        // short and a new key is rarely on page one: every read here follows nextCursor to the end.
        async function allPublicKeys(c: VectrosClient) {
            const out: Array<{ keyId?: string; contextId?: string; status?: string }> = [];
            for (let startFrom: string | undefined, pages = 0; pages < 50; pages++) {
                const page = await c.auth.listPublicAppKeys({ limit: 100, ...(startFrom ? { startFrom } : {}) });
                out.push(...(page.data ?? []));
                startFrom = page.nextCursor ?? undefined;
                if (!startFrom) break;
            }
            return out;
        }

        test('without a public-keys verb the key routes are 403; public-keys:r lists but cannot issue', async () => {
            const userIds: string[] = [];
            try {
                const outsider = await client.identity.createUser({ body: { externalId: uniqueTag() } });
                userIds.push(outsider.id!);
                const lister = await client.identity.createUser({ body: { externalId: uniqueTag() } });
                userIds.push(lister.id!);

                const none = await mintCapableKey(ctxId, outsider.id!, ['records:r'], undefined);
                try {
                    await expect(none.scoped.auth.listPublicAppKeys({})).rejects.toMatchObject({ statusCode: 403 });
                } finally {
                    await tryCleanup('probe key', () => client.auth.revokeScopedKey({ keyId: none.keyId }));
                }
                const reader = await mintCapableKey(ctxId, lister.id!, ['public-keys:r'], undefined);
                try {
                    for (const k of await allPublicKeys(reader.scoped)) expect(k.contextId).toBe(ctxId);
                    await expect(reader.scoped.auth.createPublicAppKey({ contextId: ctxId })).rejects.toMatchObject({ statusCode: 403 });
                } finally {
                    await tryCleanup('probe key', () => client.auth.revokeScopedKey({ keyId: reader.keyId }));
                }
            } finally {
                for (const id of userIds) {
                    await tryCleanup('profile', () => client.auth.deleteAccessProfile({ contextId: ctxId, principalId: `usr_${id}` }));
                    await tryCleanup('user', () => client.identity.deleteUser({ id }));
                }
            }
        });

        test("another context's key is never listed to a confined credential, and revoking it is the uniform 404", async () => {
            const ctxB = ('capb' + uniqueTag()).slice(0, 31);
            await client.auth.createAppContext({ body: { contextId: ctxB, name: 'capabilities spec, second context' } });
            const user = await client.identity.createUser({ body: { externalId: uniqueTag() } });
            let foreignKeyId: string | undefined;
            try {
                const foreign = await client.auth.createPublicAppKey({ contextId: ctxB, keyClass: 'pub' });
                foreignKeyId = foreign.keyId!;
                const { scoped, keyId } = await mintCapableKey(ctxId, user.id!, ['public-keys:crd'], undefined);
                try {
                    expect((await allPublicKeys(scoped)).map((k) => k.keyId)).not.toContain(foreignKeyId);
                    await expect(scoped.auth.revokePublicAppKey({ keyId: foreignKeyId })).rejects.toMatchObject({ statusCode: 404 });
                } finally {
                    await tryCleanup('probe key', () => client.auth.revokeScopedKey({ keyId }));
                }
            } finally {
                if (foreignKeyId) await tryCleanup('foreign publishable key', () => client.auth.revokePublicAppKey({ keyId: foreignKeyId! }));
                await tryCleanup('profile', () => client.auth.deleteAccessProfile({ contextId: ctxId, principalId: `usr_${user.id}` }));
                await tryCleanup('user', () => client.identity.deleteUser({ id: user.id! }));
                await tryCleanup('context B', () => client.auth.deleteAppContext({ contextId: ctxB, confirm: ctxB }));
            }
        });

        test('public-keys:crd issues, lists and revokes in its OWN context only; another context is 403', async () => {
            const user = await client.identity.createUser({ body: { externalId: uniqueTag() } });
            const issued: string[] = [];
            try {
                const { scoped, keyId } = await mintCapableKey(ctxId, user.id!, ['public-keys:crd'], undefined);
                try {
                    const key = await scoped.auth.createPublicAppKey({ contextId: ctxId, keyClass: 'pub' });
                    issued.push(key.keyId!);
                    expect(key.appKey).toMatch(/^pub_/);
                    expect(key.contextId).toBe(ctxId);
                    expect(key.status).toBe('ACTIVE');
                    expect(key.serverSecret).toBeUndefined();

                    // The credential is confined to ctxId: issuing for the default context is refused before any
                    // existence check, whatever that context holds.
                    await expect(scoped.auth.createPublicAppKey({ contextId: 'default' })).rejects.toMatchObject({ statusCode: 403 });

                    // the list is read from an index that catches up shortly after a write
                    let listed = await allPublicKeys(scoped);
                    for (let i = 0; i < 10 && !listed.some((k) => k.keyId === key.keyId); i++) {
                        await sleep(2000);
                        listed = await allPublicKeys(scoped);
                    }
                    expect(listed.map((k) => k.keyId)).toContain(key.keyId);
                    for (const k of listed) expect(k.contextId).toBe(ctxId);

                    const revoked = await scoped.auth.revokePublicAppKey({ keyId: key.keyId! });
                    expect((revoked.revoked ?? []).map((k) => k.keyId)).toContain(key.keyId);
                    let after = await allPublicKeys(scoped);
                    for (let i = 0; i < 10 && after.find((k) => k.keyId === key.keyId)?.status !== 'REVOKED'; i++) {
                        await sleep(2000);
                        after = await allPublicKeys(scoped);
                    }
                    expect(after.find((k) => k.keyId === key.keyId)?.status).toBe('REVOKED');
                    issued.length = 0;
                } finally {
                    await tryCleanup('probe key', () => client.auth.revokeScopedKey({ keyId }));
                }
            } finally {
                for (const k of issued) await tryCleanup('publishable key', () => client.auth.revokePublicAppKey({ keyId: k }));
                await tryCleanup('profile', () => client.auth.deleteAccessProfile({ contextId: ctxId, principalId: `usr_${user.id}` }));
                await tryCleanup('user', () => client.identity.deleteUser({ id: user.id! }));
            }
        });
    });
});
