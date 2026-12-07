/**
 * Jest global setup: registers the `org` and `client` namespaces on the account, once, before any spec runs.
 *
 * Many examples write `org:<id>` and `client:<id>` scope values. A write that adds a value in a namespace that is not
 * registered for the app context is refused with a `400`, and an account does not have these two namespaces at signup. This
 * step registers each one that is missing, tenant-wide and entity-backed, with the ranks the API reference recommends (`org`
 * 1000, `client` 2000). A namespace the account already has is left exactly as it is.
 *
 * It needs a key that may register namespaces (a root API key). It never stops the run: when it cannot check or register a
 * namespace (another key, a rank already taken, no API reachable, as for the offline examples), it prints a warning and the
 * examples that write values in that namespace then fail with the API's own `400`. The step itself is in `namespaceSetup.ts`.
 */
import { ensureNamespaces as ensure, type NamespaceApi } from './namespaceSetup';

const NAMESPACES = [
    { namespace: 'org', specificityRank: 1000 },
    { namespace: 'client', specificityRank: 2000 },
];

export default async function ensureNamespaces(): Promise<void> {
    let api: NamespaceApi;
    try {
        // Loaded here, not at the top: the client reads its key and base URL when it loads, and a missing one is reported
        // below as a warning instead of stopping the run.
        api = (await import('./client')).client.identity;
    } catch (err) {
        console.warn(`Skipped registering the 'org' and 'client' namespaces: ${(err as Error)?.message ?? String(err)}`);
        return;
    }
    const outcomes = await ensure(api, NAMESPACES);
    outcomes.forEach((outcome, i) => {
        if (outcome === 'registered') {
            console.log(`Registered the '${NAMESPACES[i].namespace}' namespace on this account (tenant-wide, entity-backed).`);
        }
    });
}
