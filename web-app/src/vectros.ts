/** Sign-in, and the Vectros client that acts as the signed-in person. */
import { getVectrosApiToken, getVectrosResolvedScope, setPartnerApiTokenMinter } from '@vectros-ai/react/core';
import { Auth0AuthProvider } from '@vectros-ai/react/providers/auth0';
import { VectrosClient } from '@vectros-ai/sdk';

function setting(name: string): string {
  const value = import.meta.env[name] as string | undefined;
  if (!value) throw new Error(`${name} is not set. Copy .env.example to .env.local and fill it in.`);
  return value;
}

const apiUrl = setting('VITE_VECTROS_API_URL');

export const auth = new Auth0AuthProvider({
  domain: setting('VITE_AUTH0_DOMAIN'),
  clientId: setting('VITE_AUTH0_CLIENT_ID'),
  redirectUri: `${window.location.origin}/callback`,
  exchangeEndpoint: `${apiUrl}/v1/auth/token/exchange`,
  authorizationParams: { audience: setting('VITE_AUTH0_AUDIENCE') },
});

// After sign-in, the Auth0 token is exchanged for a short-lived Vectros token that can do what the person's role
// allows and nothing more. The first exchange signs a new person up. The token is cached and renewed for you.
setPartnerApiTokenMinter((tenantId, contextId) => auth.mintPartnerApiToken(tenantId, contextId));

// A label for the cached token. The tenant and the app context come from the audience, not from here.
const SESSION = 'app';

export const vectros = new VectrosClient({ environment: apiUrl, token: () => getVectrosApiToken(SESSION) });

/** The signed-in person's Vectros user id. A record they created carries it in `userId`. */
export async function myUserId(): Promise<string | null> {
  return (await getVectrosResolvedScope(SESSION))?.identity.userId ?? null;
}
