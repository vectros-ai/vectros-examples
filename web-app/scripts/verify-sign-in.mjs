#!/usr/bin/env node
/**
 * Prove to Vectros that the sign-in provider is yours, without copying a token by hand.
 *
 *   npm run verify-sign-in
 *   npm run verify-sign-in -- --tenant live --env .env.production.local
 *
 * It signs you in through this app's own Auth0 application and passes the access token to `vectros issuers verify`
 * on standard input. The token is never printed or written to disk. Run it once per tenant, after the challenge is
 * in Auth0 (README, step 4), with the dev server stopped: it borrows that address for the sign-in.
 */
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

export const CHALLENGE_CLAIM = 'https://vectros.ai/claims/issuer_challenge';
const REDIRECT_URI = 'http://localhost:5173/callback'; // the callback the app itself uses, so it is already allowed
const SIGN_IN_TIMEOUT_MS = 5 * 60_000;

const random = () => randomBytes(32).toString('base64url');

/** The Auth0 sign-in address, with the values needed to finish the sign-in (PKCE, so no client secret). */
export function startSignIn({ domain, clientId, audience }) {
  const state = random();
  const verifier = random();
  const url = new URL(`https://${domain}/authorize`);
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    audience,
    scope: 'openid email profile',
    state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  }).toString();
  return { url: url.href, state, verifier };
}

/** The code from Auth0's redirect. Throws when Auth0 refused, or when the redirect is not the answer to our request. */
export function codeFromCallback(requestUrl, state) {
  const params = new URL(requestUrl, REDIRECT_URI).searchParams;
  if (params.get('state') !== state) throw new Error('This answer does not belong to this sign-in. Run the command again.');
  if (params.has('error')) throw new Error(`Auth0 refused the sign-in: ${params.get('error_description') ?? params.get('error')}`);
  const code = params.get('code');
  if (!code) throw new Error('Auth0 sent no sign-in code. Run the command again.');
  return code;
}

/** Trades the code for the access token. */
export async function accessToken({ domain, clientId }, code, verifier, fetchImpl = fetch) {
  const response = await fetchImpl(`https://${domain}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      grant_type: 'authorization_code',
      client_id: clientId,
      code,
      code_verifier: verifier,
      redirect_uri: REDIRECT_URI,
    }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.access_token) {
    throw new Error(`Auth0 did not return a token (${response.status}): ${body.error_description ?? body.error ?? 'no reason given'}`);
  }
  return body.access_token;
}

/** What is wrong with the token, or undefined. Only a quick look, to say early what to fix: Vectros makes the real checks. */
export function problemWith(token) {
  let claims;
  try {
    claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
  } catch {
    return 'Auth0 returned a token that is not a JWT. Check that VITE_AUTH0_AUDIENCE is exactly the identifier of your API in Auth0.';
  }
  if (!claims?.[CHALLENGE_CLAIM]) {
    return (
      'The token does not carry the challenge. In Auth0, check that the Action is deployed, that it is in the post-login\n' +
      '  flow, and that its VECTROS_ISSUER_NONCE secret is set. Then run this again.'
    );
  }
  return undefined;
}

/** `--name value` pairs, over the defaults. */
export function options(argv) {
  const values = { tenant: 'test', env: '.env.local', blueprint: 'blueprint/my-app.blueprint.yaml' };
  for (let i = 0; i < argv.length; i += 2) {
    const name = argv[i].replace(/^--/, '');
    if (!argv[i].startsWith('--') || !Object.hasOwn(values, name) || !argv[i + 1]) {
      throw new Error(`Cannot read '${argv[i]}'. Options: --tenant test|live, --env <file>, --blueprint <file>`);
    }
    values[name] = argv[i + 1];
  }
  if (!['test', 'live'].includes(values.tenant)) throw new Error('--tenant must be test or live.');
  return values;
}

/** The app context and the issuer id the blueprint declares. */
export function idsFrom(blueprint) {
  const value = (pattern, name) => {
    const id = blueprint.match(pattern)?.[1];
    if (!id) throw new Error(`Could not find ${name} in the blueprint.`);
    return id;
  };
  return {
    context: value(/^contextId:\s*["']?([a-z][a-z0-9-]*)/m, 'contextId'),
    issuerId: value(/^\s*-?\s*issuerId:\s*["']?([A-Za-z0-9_-]+)/m, 'issuerId'),
  };
}

/** What the CLI is asked to do. The CLI refuses to verify unless the tenant is named. */
export function verifyArgs({ context, issuerId, tenant }) {
  return ['issuers', 'verify', issuerId, '--context', context, '--tenant', tenant, '--idp-token-file', '-'];
}

/** Waits for Auth0 to send the browser back, and returns the code. */
function waitForCode(state, onListening) {
  return new Promise((resolve, reject) => {
    const server = createServer((request, response) => {
      if (!request.url?.startsWith('/callback')) {
        response.writeHead(404).end();
        return;
      }
      let outcome;
      try {
        const code = codeFromCallback(request.url, state);
        outcome = () => resolve(code);
      } catch (error) {
        outcome = () => reject(error);
      }
      response.writeHead(200, { 'Content-Type': 'text/plain', Connection: 'close' }).end('Close this tab and go back to the terminal.');
      finish(outcome);
    });
    const timer = setTimeout(() => finish(() => reject(new Error('No sign-in within five minutes. Run the command again.'))), SIGN_IN_TIMEOUT_MS);
    const finish = (outcome) => {
      clearTimeout(timer);
      server.close();
      outcome();
    };
    server.on('error', (error) =>
      finish(() => reject(error.code === 'EADDRINUSE' ? new Error('Port 5173 is in use. Stop the dev server and run this again.') : error)),
    );
    server.listen(5173, 'localhost', onListening);
  });
}

async function main() {
  const { tenant, env, blueprint } = options(process.argv.slice(2));
  const { context, issuerId } = idsFrom(readFileSync(blueprint, 'utf8'));
  process.loadEnvFile(env);
  const app = {};
  for (const [key, name] of [['domain', 'VITE_AUTH0_DOMAIN'], ['clientId', 'VITE_AUTH0_CLIENT_ID'], ['audience', 'VITE_AUTH0_AUDIENCE']]) {
    app[key] = process.env[name];
    if (!app[key]) throw new Error(`${name} is not set in ${env}.`);
  }

  const { url, state, verifier } = startSignIn(app);
  const code = await waitForCode(state, () => console.log(`\n  Open this address and sign in:\n\n  ${url}\n`));
  const token = await accessToken(app, code, verifier);
  const problem = problemWith(token);
  if (problem) throw new Error(problem);

  console.log('  Signed in, and the challenge is in the token. Asking Vectros to check it.');
  // On Windows npm installs `vectros.cmd`, which only a shell can start. The two ids were matched against a plain
  // pattern above, so there is nothing in the arguments for the shell to interpret.
  const cli = spawn('vectros', verifyArgs({ context, issuerId, tenant }), { stdio: ['pipe', 'inherit', 'inherit'], shell: process.platform === 'win32' });
  cli.on('error', () => {
    console.error('  Could not start the Vectros CLI. Install it with: npm install -g @vectros-ai/cli');
    process.exitCode = 1;
  });
  cli.on('close', (status) => {
    process.exitCode = status ?? 1;
  });
  cli.stdin.on('error', () => {}); // the CLI may stop before it reads the token; its own message says why
  cli.stdin.end(token);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`\n  ${error.message}\n`);
    process.exitCode = 1;
  });
}
