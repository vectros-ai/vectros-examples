/**
 * The step the suite's global setup (`ensureNamespaces.ts`) runs: registers each namespace the examples write values in, when
 * the account does not have it. Kept apart from the API client so it can be checked offline (`ensure-namespaces.unit.spec.ts`).
 *
 * It never stops the run. A namespace it could not check or register is reported with a warning, and the examples that write
 * values in it then fail with the API's own `400`, which names the namespace.
 */

/** The two identity calls the step makes, in the shape of the SDK's `client.identity`. */
export interface NamespaceApi {
    getNamespace(request: { namespace: string }): Promise<unknown>;
    registerNamespace(request: { body: { namespace: string; specificityRank: number; entityBacked: boolean } }): Promise<unknown>;
}

export interface NamespaceToEnsure {
    namespace: string;
    specificityRank: number;
}

/** What happened to one namespace. */
export type NamespaceOutcome = 'present' | 'registered' | 'not-ensured';

export function statusOf(err: unknown): number | undefined {
    const code = (err as { statusCode?: unknown } | null)?.statusCode;
    return typeof code === 'number' ? code : undefined;
}

function describe(err: unknown): string {
    const status = statusOf(err);
    const body = (err as { body?: unknown } | null)?.body;
    const message = (body as { message?: unknown } | null)?.message ?? (err as { message?: unknown } | null)?.message;
    return `${status !== undefined ? `${status} ` : ''}${typeof message === 'string' ? message : String(err)}`;
}

async function isRegistered(api: NamespaceApi, namespace: string): Promise<boolean> {
    try {
        await api.getNamespace({ namespace });
        return true;
    } catch (err) {
        if (statusOf(err) === 404) return false;
        throw err;
    }
}

export async function ensureNamespace(
    api: NamespaceApi,
    { namespace, specificityRank }: NamespaceToEnsure,
    warn: (message: string) => void = console.warn,
): Promise<NamespaceOutcome> {
    try {
        if (await isRegistered(api, namespace)) return 'present'; // left exactly as it is
        try {
            await api.registerNamespace({ body: { namespace, specificityRank, entityBacked: true } });
            return 'registered';
        } catch (err) {
            // Another run may have registered it in the meantime (the API answers "already registered" with a 400).
            if (await isRegistered(api, namespace)) return 'present';
            throw err;
        }
    } catch (err) {
        warn(
            `Could not register the '${namespace}' namespace on this account (${describe(err)}). The examples that write ` +
            `'${namespace}:' scope values need it: register it with POST /v1/namespaces (a root API key), then run them again.`,
        );
        return 'not-ensured';
    }
}

export async function ensureNamespaces(
    api: NamespaceApi,
    namespaces: ReadonlyArray<NamespaceToEnsure>,
    warn: (message: string) => void = console.warn,
): Promise<NamespaceOutcome[]> {
    const outcomes: NamespaceOutcome[] = [];
    for (const ns of namespaces) outcomes.push(await ensureNamespace(api, ns, warn));
    return outcomes;
}
