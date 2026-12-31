/**
 * public-token-required.spec.ts: a browser key that requires a signed token, live, through the edge:
 * `POST /v1/admin/public-keys` with `tokenMode: required`, then `GET /v1/public/records/{type}/{publicId}` with the key in `k` and a token
 * the spec signs itself in the `X-Vectros-Public-Token` header.
 *
 *   1. it creates an app context of its own and, in it, a record-mode type, public while `state` is `live`, with one live record;
 *   2. it issues a token-required browser key for that context, and reads the same token secret back with a repeated `Idempotency-Key`;
 *   3. without a token the read is 403 `PUBLIC_TOKEN_REQUIRED`; with a malformed token or a wrong signature, 403
 *      `PUBLIC_TOKEN_INVALID`; with an expired one, 403 `PUBLIC_TOKEN_EXPIRED`;
 *   4. with a valid token the record is served, `Cache-Control: private, no-store`;
 *   5. a token whose forced filter excludes the record gets the same 404 as an identifier that names no record, and an empty last page
 *      of the list; a token whose filters name only another type is 403 `PUBLIC_TOKEN_TYPE_NOT_ALLOWED`;
 *   6. a server key cannot require tokens (400).
 *
 * The context is the spec's own because the other public specs read with whichever active browser key the default context holds, and one
 * that requires a token would refuse them. Deleting it when the spec ends removes the type, the record and the key.
 *
 * PRECONDITIONS, on the account of the key `publicAccessApiKey()` picks: public access is turned on and a public budget is chosen. Each
 * missing precondition FAILS the spec, naming it.
 *
 * The routes are called over HTTP directly, so the spec does not depend on an SDK release that has them.
 */
import { createHmac } from 'crypto';
import { rateLimitAwareFetch } from '../src/rateLimitFetch';
import { uniqueTag, tryCleanup, sleep, publicAccessApiKey } from '../src/helpers';

type Json = Record<string, any>;
interface Reply { status: number; body: Json; headers: Headers }

const TOKEN_HEADER = 'X-Vectros-Public-Token';

function baseUrl(): string {
    const u = process.env.VECTROS_API_BASE_URL;
    if (!u) throw new Error('VECTROS_API_BASE_URL required');
    return u.replace(/\/+$/, '');
}

function parse(text: string): Json {
    try { return text ? JSON.parse(text) : {}; } catch { return { raw: text }; }
}

async function call(method: string, path: string, body?: Json, extra: Record<string, string> = {}, credential = publicAccessApiKey()): Promise<Reply> {
    const resp = await rateLimitAwareFetch(`${baseUrl()}${path}`, {
        method,
        headers: { Authorization: `Bearer ${credential}`, ...(body ? { 'Content-Type': 'application/json' } : {}), ...extra },
        body: body ? JSON.stringify(body) : undefined,
    });
    return { status: resp.status, body: parse(await resp.text()), headers: resp.headers };
}

/** An anonymous read: the publishable key in `k`, the token (if any) in its header, no other credential. */
async function publicGet(appKey: string, typeName: string, publicId: string, token?: string): Promise<Reply> {
    return publicRead(`${encodeURIComponent(typeName)}/${encodeURIComponent(publicId)}?k=${encodeURIComponent(appKey)}`, token);
}

async function publicRead(pathAndQuery: string, token?: string): Promise<Reply> {
    const resp = await rateLimitAwareFetch(
        `${baseUrl()}/v1/public/records/${pathAndQuery}`,
        { headers: { Accept: 'application/json', ...(token !== undefined ? { [TOKEN_HEADER]: token } : {}) } });
    return { status: resp.status, body: parse(await resp.text()), headers: resp.headers };
}

const b64url = (s: string) => Buffer.from(s, 'utf8').toString('base64url');

/** A token as your server would sign one: HS256 over the header and claims, keyed with the token secret's characters. */
function sign(tokenSecret: string, claims: Json): string {
    const signing = `${b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))}.${b64url(JSON.stringify(claims))}`;
    return `${signing}.${createHmac('sha256', Buffer.from(tokenSecret, 'ascii')).update(signing).digest('base64url')}`;
}

function expectStatus(r: Reply, status: number): void {
    if (r.status !== status) throw new Error(`expected ${status}, got ${r.status}: ${JSON.stringify(r.body)}`);
}

function assertPreconditions(r: Reply): void {
    const code = r.body.errorCode;
    if (code === 'PUBLIC_ACCESS_NOT_ENABLED') {
        throw new Error('PRECONDITION: public access is not turned on for this account; the account owner must enable it before this spec can run.');
    }
    if (code === 'PUBLIC_BUDGET_MODE_UNSET') {
        throw new Error('PRECONDITION: no public budget is chosen for this account; the account owner must choose one before this spec can run.');
    }
}

async function removed(r: Promise<Reply>): Promise<Reply> {
    const reply = await r;
    if (reply.status >= 300 && reply.status !== 404) throw new Error(`cleanup answered ${reply.status}: ${JSON.stringify(reply.body)}`);
    return reply;
}

describe('public read with a token-required browser key', () => {
    let contextId: string | undefined;
    let userId: string | undefined;
    let scopedKeyId: string | undefined;
    afterAll(async () => {
        if (scopedKeyId) await tryCleanup('scoped key', () => removed(call('DELETE', `/v1/admin/keys/scoped/${scopedKeyId}`)));
        if (contextId) {
            await tryCleanup('app context', () => removed(call('DELETE', `/v1/app-contexts/${contextId}?confirm=${contextId}`)));
        }
        if (userId) await tryCleanup('user', () => removed(call('DELETE', `/v1/users/${userId}`)));
    });

    test('a server key cannot require tokens', async () => {
        const r = await call('POST', '/v1/admin/public-keys', { keyClass: 'pubs', tokenMode: 'required' });
        expectStatus(r, 400);
        expect(r.body.message ?? r.body.error ?? '').toMatch(/tokenMode/);
    });

    test('no token, a malformed one and an expired one are refused; a valid one is served privately; a forced filter narrows to 404', async () => {
        const tag = uniqueTag().replace(/[^a-z0-9]/gi, '').toLowerCase();
        const typeName = `smoke_tok_${tag}`;
        const context = await call('POST', '/v1/app-contexts', { contextId: `ctx-tok-${tag}`.slice(0, 31), name: 'Token probe' });
        expectStatus(context, 201);
        contextId = context.body.contextId as string;
        const user = await call('POST', '/v1/users', { externalId: `pubtoken-${tag}`, email: `pubtoken-${tag}@example.com` });
        if (user.status >= 300) throw new Error(`creating the owner user answered ${user.status}: ${JSON.stringify(user.body)}`);
        userId = user.body.id as string;

        // the type is created with a token confined to this context that names no owner: the first schema of a type has none
        const minted = await call('POST', '/v1/auth/token', { contextId, scope: { allowedActions: ['schemas:c', 'schemas:r'] } });
        if (minted.status >= 300) throw new Error(`minting the context token answered ${minted.status}: ${JSON.stringify(minted.body)}`);
        const base = {
            typeName, displayName: 'Token probe', indexMode: 'NONE', allowedSurfaces: ['record'],
            fields: [{ fieldId: 'title', fieldType: 'string' }, { fieldId: 'state', fieldType: 'string', filterable: true }],
            lookupFields: [{ fieldName: 'state' }], erasedWith: ['userId'],
        };
        const type = await call('POST', '/v1/schemas', base, {}, minted.body.token as string);
        expectStatus(type, 201);

        // publishing it, and writing the record, take a key that holds the publish capability in this context
        const profile = await call('POST', `/v1/app-contexts/${contextId}/profiles`, {
            principalId: `usr_${userId}`,
            scopes: [{ allowed_actions: ['schemas:ru', 'records:cr'], granted_capabilities: ['public-publish'], data_scope: { userId: [userId, null] } }],
        });
        expectStatus(profile, 201);
        const ping = await call('GET', '/v1/ping');
        expectStatus(ping, 200);
        const scoped = await call('POST', '/v1/admin/keys/scoped',
            { keyName: `token-probe-${tag}`, tenantId: ping.body.tenantId, contextId, userId });
        expectStatus(scoped, 201);
        scopedKeyId = scoped.body.keyId as string;
        const inContext = scoped.body.rawKey as string;

        const published = await call('PUT', `/v1/schemas/${type.body.id}`,
            { publicView: { mode: 'record', cacheSeconds: 0, publishWhen: { field: 'state', in: ['live'] } } }, {}, inContext);
        assertPreconditions(published);
        expectStatus(published, 200);
        const rec = await call('POST', '/v1/records',
            { typeName, schemaId: type.body.id, userId, payload: { title: 'Visible', state: 'live' } }, {}, inContext);
        expectStatus(rec, 201);
        expect(rec.body.publicState).toBe('PUBLISHED');
        const publicId = rec.body.publicId as string;
        expect(typeof publicId).toBe('string');

        const issue = () => call('POST', '/v1/admin/public-keys', { contextId, keyClass: 'pub', tokenMode: 'required' },
            { 'Idempotency-Key': `smoke-token-${tag}` });
        const issued = await issue();
        assertPreconditions(issued);
        expectStatus(issued, 201);
        expect(issued.body.tokenMode).toBe('required');
        const appKey = issued.body.appKey as string;
        const tokenSecret = issued.body.tokenSecret as string;
        expect(tokenSecret).toMatch(/^[A-Za-z0-9_-]{43}$/);
        const again = await issue();
        expect(again.body.appKey).toBe(appKey);
        expect(again.body.tokenSecret).toBe(tokenSecret);

        const now = () => Math.floor(Date.now() / 1000);
        const valid = () => sign(tokenSecret, { exp: now() + 300, rk: 'smoke-visitor' });

        // a new key reaches the edge shortly after its issue: poll until the valid token is served
        let ok: Reply = { status: 0, body: {}, headers: new Headers() };
        const deadline = Date.now() + 120_000;
        while (Date.now() < deadline) {
            ok = await publicGet(appKey, typeName, publicId, valid());
            assertPreconditions(ok);
            if (ok.status === 200) break;
            await sleep(3000);
        }
        expectStatus(ok, 200);
        expect(ok.body.fields?.title).toBe('Visible');
        expect(ok.headers.get('cache-control')).toBe('private, no-store');

        const none = await publicGet(appKey, typeName, publicId);
        expectStatus(none, 403);
        expect(none.body.errorCode).toBe('PUBLIC_TOKEN_REQUIRED');

        const malformed = await publicGet(appKey, typeName, publicId, 'not-a-token');
        expectStatus(malformed, 403);
        expect(malformed.body.errorCode).toBe('PUBLIC_TOKEN_INVALID');

        const forged = valid().replace(/\.[^.]+$/, '.' + 'A'.repeat(43));
        const forgedReply = await publicGet(appKey, typeName, publicId, forged);
        expectStatus(forgedReply, 403);
        expect(forgedReply.body.errorCode).toBe('PUBLIC_TOKEN_INVALID');

        const expired = await publicGet(appKey, typeName, publicId, sign(tokenSecret, { exp: now() - 120, rk: 'smoke-visitor' }));
        expectStatus(expired, 403);
        expect(expired.body.errorCode).toBe('PUBLIC_TOKEN_EXPIRED');

        const narrowed = await publicGet(appKey, typeName, publicId,
            sign(tokenSecret, { exp: now() + 300, rk: 'smoke-visitor', flt: { [typeName]: { state: 'archived' } } }));
        const missing = await publicGet(appKey, typeName, 'AAAAAAAAAAAA', valid());
        expectStatus(narrowed, 404);
        expect(narrowed.body.errorCode).toBe(missing.body.errorCode);

        const list = (claims: Json) => publicRead(`${encodeURIComponent(typeName)}?k=${encodeURIComponent(appKey)}&state=live`,
            sign(tokenSecret, { exp: now() + 300, rk: 'smoke-visitor', ...claims }));
        const listed = await list({ flt: { '*': {} } });
        expectStatus(listed, 200);
        expect(listed.body.data.map((d: Json) => d.publicId)).toEqual([publicId]);
        const notFilterable = await list({ flt: { [typeName]: { title: 'Another title' } } });
        // `title` is not declared filterable, so a token cannot filter by it: the signer is told, and nothing is served
        expectStatus(notFilterable, 400);
        expect(notFilterable.body.errorCode).toBe('PUBLIC_TOKEN_FILTER_INVALID');
        const empty = await list({ flt: { [typeName]: { state: 'archived' } } });
        expectStatus(empty, 200);
        expect(empty.body.data).toEqual([]);
        expect(empty.body.nextCursor ?? null).toBeNull();
        const otherType = await list({ flt: { [`${typeName}_other`]: {} } });
        expectStatus(otherType, 403);
        expect(otherType.body.errorCode).toBe('PUBLIC_TOKEN_TYPE_NOT_ALLOWED');
    }, 240_000);
});
