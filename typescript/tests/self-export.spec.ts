/**
 * self-export.spec.ts — `/v1/me/export`, an end user exporting their own data.
 *
 * Starting or downloading an export needs a fresh sign-in at the app's identity provider (an ID token
 * whose `auth_time` is minutes old), which a smoke run cannot produce. So this spec covers what can be
 * proved without one: every refusal that comes BEFORE the sign-in proof is checked, each with its exact
 * status and `errorCode`, and none of them creates anything.
 *
 *   - a root API key is refused on every route: they only serve a token bound to one user in one app
 *     context;
 *   - a user token in a context that has not switched the feature on is refused for a new export, but
 *     can still read (no export yet: 404);
 *   - `includeTypes` is checked before the sign-in: an empty list, more than 50 names or a malformed
 *     name is a 400;
 *   - with the switch on and no identity provider registered, a new export is refused before any token
 *     is checked;
 *   - an unknown export id is a 404 for read and download.
 *
 * The context, the user and the tokens are created here and removed at the end.
 */
import { client } from '../src/client';
import { uniqueTag, tryCleanup } from '../src/helpers';

type Json = Record<string, unknown>;
interface Reply { status: number; body: Json; }
interface MintedToken { token: string; expiresAt: number; }

function baseUrl(): string {
    const u = process.env.VECTROS_API_BASE_URL;
    if (!u) throw new Error('VECTROS_API_BASE_URL required');
    return u.replace(/\/+$/, '');
}

function rootKey(): string {
    const k = process.env.VECTROS_API_KEY;
    if (!k) throw new Error('VECTROS_API_KEY required');
    return k;
}

// Raw fetch, so each check sees the exact status and `errorCode`.
async function call(method: string, path: string, token: string, body?: Json): Promise<Reply> {
    const resp = await fetch(`${baseUrl()}${path}`, {
        method,
        headers: {
            Authorization: `Bearer ${token}`,
            ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
    });
    const text = await resp.text();
    let parsed: Json = {};
    try { parsed = text ? JSON.parse(text) : {}; } catch { parsed = { raw: text }; }
    return { status: resp.status, body: parsed };
}

function expectStatus(r: Reply, status: number): void {
    if (r.status !== status) throw new Error(`expected ${status}, got ${r.status}: ${JSON.stringify(r.body)}`);
}

function expectError(r: Reply, status: number, errorCode: string): void {
    expectStatus(r, status);
    expect(r.body.errorCode).toBe(errorCode);
}

// Any well-formed string: every refusal checked here comes before the token is read.
const NOT_A_REAL_ID_TOKEN = 'eyJhbGciOiJSUzI1NiJ9.e30.c2ln';
const UNKNOWN_EXPORT_ID = 'exp_00000000000000000000000000000000';

describe('self-export (/v1/me/export)', () => {
    const ctxId = ('selfexport' + uniqueTag()).slice(0, 31);
    let userId = '';
    let userToken = '';

    beforeAll(async () => {
        const created = await call('POST', '/v1/app-contexts', rootKey(), { contextId: ctxId, name: 'self-export spec' });
        expectStatus(created, 201);
        expect(created.body.allowSelfExport ?? false).toBe(false);
        const user = await client.identity.createUser({ body: { externalId: 'self-export-' + uniqueTag() } });
        userId = user.id!;
        // A token bound to the user: the identity in the scope is what the route reads as "me".
        const minted = (await client.auth.mintToken({
            userId, contextId: ctxId, scope: { allowedActions: ['records:r'], identity: { userId } },
        })) as MintedToken;
        userToken = minted.token;
    });

    afterAll(async () => {
        if (userId) await tryCleanup('user', () => client.identity.deleteUser({ id: userId }));
        await tryCleanup('context', () => client.auth.deleteAppContext({ contextId: ctxId, confirm: ctxId }));
    });

    test('a root API key is refused on every route', async () => {
        const proof = { idToken: NOT_A_REAL_ID_TOKEN };
        expectError(await call('POST', '/v1/me/export', rootKey(), proof), 403, 'SELF_EXPORT_SCOPED_TOKEN_REQUIRED');
        expectError(await call('GET', '/v1/me/export', rootKey()), 403, 'SELF_EXPORT_SCOPED_TOKEN_REQUIRED');
        expectError(await call('GET', `/v1/me/export/${UNKNOWN_EXPORT_ID}`, rootKey()), 403, 'SELF_EXPORT_SCOPED_TOKEN_REQUIRED');
        expectError(await call('POST', `/v1/me/export/${UNKNOWN_EXPORT_ID}/download`, rootKey(), proof), 403,
            'SELF_EXPORT_SCOPED_TOKEN_REQUIRED');
    });

    test('switched off: a new export is refused, reading still works', async () => {
        expectError(await call('POST', '/v1/me/export', userToken, { idToken: NOT_A_REAL_ID_TOKEN }), 403, 'SELF_EXPORT_NOT_ENABLED');
        expectStatus(await call('GET', '/v1/me/export', userToken), 404);
    });

    test('switched on with no identity provider: refused before the token is checked', async () => {
        const updated = await call('PUT', `/v1/app-contexts/${encodeURIComponent(ctxId)}`, rootKey(),
            { contextId: ctxId, name: 'self-export spec', allowSelfExport: true, selfExportMasksSensitive: true });
        expectStatus(updated, 200);
        expect(updated.body.allowSelfExport).toBe(true);
        expect(updated.body.selfExportMasksSensitive).toBe(true);

        expectError(await call('POST', '/v1/me/export', userToken, { idToken: NOT_A_REAL_ID_TOKEN }), 403,
            'SELF_EXPORT_NO_ACTIVE_ISSUER');
        expectStatus(await call('GET', '/v1/me/export', userToken), 404);
    });

    test('a missing ID token and a malformed includeTypes are refused before the sign-in is checked', async () => {
        expectStatus(await call('POST', '/v1/me/export', userToken, {}), 400);
        const tooMany = Array.from({ length: 51 }, (_, i) => `t${i}`);
        for (const includeTypes of [[], tooMany, ['not a type name']]) {
            expectStatus(await call('POST', '/v1/me/export', userToken, { idToken: NOT_A_REAL_ID_TOKEN, includeTypes }), 400);
        }
    });

    test('an unknown export id is not found for read and download', async () => {
        expectStatus(await call('GET', `/v1/me/export/${UNKNOWN_EXPORT_ID}`, userToken), 404);
        expectStatus(await call('POST', `/v1/me/export/${UNKNOWN_EXPORT_ID}/download`, userToken, { idToken: NOT_A_REAL_ID_TOKEN }),
            404);
    });
});
