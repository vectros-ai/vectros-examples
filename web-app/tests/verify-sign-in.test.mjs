import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { accessToken, CHALLENGE_CLAIM, codeFromCallback, idsFrom, options, problemWith, startSignIn, verifyArgs } from '../scripts/verify-sign-in.mjs';

const app = { domain: 'acme.us.auth0.com', clientId: 'client-1', audience: 'my-app-test' };
const jwt = (claims) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;

test('the sign-in asks for the API audience, with a PKCE challenge that matches the verifier', () => {
  const { url, state, verifier } = startSignIn(app);
  const query = new URL(url).searchParams;
  assert.equal(new URL(url).origin, 'https://acme.us.auth0.com');
  assert.equal(query.get('audience'), 'my-app-test');
  assert.equal(query.get('client_id'), 'client-1');
  assert.equal(query.get('state'), state);
  assert.equal(query.get('code_challenge'), createHash('sha256').update(verifier).digest('base64url'));
  assert.equal(query.get('code_challenge_method'), 'S256');
  assert.equal(query.get('redirect_uri'), 'http://localhost:5173/callback');
  assert.ok(!url.includes(verifier), 'the verifier stays here');
  assert.notEqual(startSignIn(app).state, state, 'fresh each time');
});

test('a redirect with another state is refused, even when it carries a code or an error', () => {
  assert.equal(codeFromCallback('/callback?code=abc&state=s1', 's1'), 'abc');
  assert.throws(() => codeFromCallback('/callback?code=abc&state=other', 's1'), /does not belong/);
  assert.throws(() => codeFromCallback('/callback?error=access_denied', 's1'), /does not belong/);
});

test('a refusal by Auth0 is shown in its own words', () => {
  assert.throws(() => codeFromCallback('/callback?state=s1&error=x&error_description=Not+authorized', 's1'), /Not authorized/);
  assert.throws(() => codeFromCallback('/callback?state=s1', 's1'), /no sign-in code/);
});

test('the code is traded with the verifier and no client secret', async () => {
  let sent;
  const reply = (status, body) => async (url, init) => {
    sent = { url, body: JSON.parse(init.body) };
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  };
  assert.equal(await accessToken(app, 'abc', 'ver', reply(200, { access_token: 'tok' })), 'tok');
  assert.equal(sent.url, 'https://acme.us.auth0.com/oauth/token');
  assert.equal(sent.body.code_verifier, 'ver');
  assert.equal(sent.body.redirect_uri, 'http://localhost:5173/callback');
  assert.ok(!('client_secret' in sent.body));
  await assert.rejects(accessToken(app, 'abc', 'ver', reply(403, { error: 'invalid_grant' })), /403.*invalid_grant/);
  await assert.rejects(accessToken(app, 'abc', 'ver', reply(502, '<html>')), /502.*no reason given/);
});

test('the CLI is told the tenant, and reads the token from standard input', () => {
  assert.deepEqual(verifyArgs({ context: 'my-app', issuerId: 'sign-in', tenant: 'test' }), [
    'issuers', 'verify', 'sign-in', '--context', 'my-app', '--tenant', 'test', '--idp-token-file', '-',
  ]);
});

test('a token without the challenge, or an opaque one, is named before Vectros is asked', () => {
  assert.equal(CHALLENGE_CLAIM, 'https://vectros.ai/claims/issuer_challenge');
  assert.equal(problemWith(jwt({ [CHALLENGE_CLAIM]: 'n' })), undefined);
  assert.match(problemWith(jwt({ sub: 'x' })), /does not carry the challenge/);
  assert.match(problemWith('opaque-token'), /not a JWT/);
});

test('the context and the issuer id come from the blueprint this app ships', () => {
  const blueprint = readFileSync(new URL('../blueprint/my-app.blueprint.yaml', import.meta.url), 'utf8');
  const { context, issuerId } = idsFrom(blueprint);
  assert.match(context, /^[a-z][a-z0-9-]{2,30}$/);
  assert.match(issuerId, /^[a-z][a-z0-9-]{2,30}$/);
  assert.throws(() => idsFrom('name: x'), /contextId/);
  // Nothing a shell would read can come out: on Windows these go through one.
  assert.deepEqual(idsFrom('contextId: a&calc\nissuerId: b|c'), { context: 'a', issuerId: 'b' });
});

test('options: the defaults, the overrides, and a refusal of anything else', () => {
  assert.equal(options([]).tenant, 'test');
  assert.deepEqual(options(['--tenant', 'live', '--env', '.env.production.local']).env, '.env.production.local');
  for (const bad of [['--tenant', 'prod'], ['--tenant'], ['live'], ['--unknown', 'x']]) assert.throws(() => options(bad), Error, bad.join(' '));
});
