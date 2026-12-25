/**
 * The API this suite runs against, read from VECTROS_API_BASE_URL. There is no default: an unset URL stops the suite
 * rather than falling back to some API, and the production API is refused unless the run says, with
 * VECTROS_SMOKE_ALLOW_PRODUCTION=1, that it targets production on purpose (a runner made for that sets it). The
 * suite writes records, documents and folders, so the key in VECTROS_API_KEY decides whose data that is, and an
 * environment that holds some other key for some other purpose must not silently point the suite at production.
 */

export const ALLOW_PRODUCTION = 'VECTROS_SMOKE_ALLOW_PRODUCTION';
const PRODUCTION_HOST = 'api.vectros.ai';

export function apiBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const raw = (env.VECTROS_API_BASE_URL ?? '').trim();
  if (raw === '') throw new Error('set VECTROS_API_BASE_URL to the Vectros API this suite should run against');
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`VECTROS_API_BASE_URL is not a URL: ${raw}`);
  }
  if (url.hostname.replace(/\.$/, '') === PRODUCTION_HOST && env[ALLOW_PRODUCTION] !== '1') {
    throw new Error(
      `VECTROS_API_BASE_URL is the production API (${PRODUCTION_HOST}). ` +
        `To run this suite against production on purpose, also set ${ALLOW_PRODUCTION}=1.`,
    );
  }
  return raw.replace(/\/+$/, '');
}
