/**
 * ensure-namespaces.unit.spec.ts: the step the suite's global setup runs to register `org` and `client`. Offline: no API, no key.
 */
import { ensureNamespace, ensureNamespaces, type NamespaceApi } from '../src/namespaceSetup';

const httpError = (statusCode: number, message = 'refused') => Object.assign(new Error(message), { statusCode, body: { message } });

/** A fake of the two identity calls: `have` is what the account holds; `register` decides what a registration does. */
function fakeApi(have: Set<string>, register: (namespace: string) => void = (ns) => { have.add(ns); }) {
    const calls: string[] = [];
    const api: NamespaceApi = {
        async getNamespace({ namespace }) {
            calls.push(`get ${namespace}`);
            if (!have.has(namespace)) throw httpError(404, 'not found');
            return { namespace };
        },
        async registerNamespace({ body }) {
            calls.push(`register ${body.namespace} ${body.specificityRank} ${body.entityBacked}`);
            register(body.namespace);
            return body;
        },
    };
    return { api, calls };
}

const ORG = { namespace: 'org', specificityRank: 1000 };

describe('ensureNamespace', () => {
    test('a namespace the account has is left as it is', async () => {
        const { api, calls } = fakeApi(new Set(['org']));
        const warn = jest.fn();
        expect(await ensureNamespace(api, ORG, warn)).toBe('present');
        expect(calls).toEqual(['get org']);
        expect(warn).not.toHaveBeenCalled();
    });

    test('a missing namespace is registered, entity-backed, at its rank', async () => {
        const { api, calls } = fakeApi(new Set());
        expect(await ensureNamespace(api, ORG, jest.fn())).toBe('registered');
        expect(calls).toEqual(['get org', 'register org 1000 true']);
    });

    test('registered by another run in the meantime (the API answers 400 "already registered"): present, no warning', async () => {
        const have = new Set<string>();
        const { api } = fakeApi(have, (ns) => { have.add(ns); throw httpError(400, `Namespace '${ns}' is already registered.`); });
        const warn = jest.fn();
        expect(await ensureNamespace(api, ORG, warn)).toBe('present');
        expect(warn).not.toHaveBeenCalled();
    });

    test('a refused registration (a rank already taken) warns with the API message and does not throw', async () => {
        const { api } = fakeApi(new Set(), () => { throw httpError(400, "'specificityRank' 1000 is already used by namespace 'team'."); });
        const warn = jest.fn();
        expect(await ensureNamespace(api, ORG, warn)).toBe('not-ensured');
        expect(warn.mock.calls[0][0]).toContain("400 'specificityRank' 1000 is already used by namespace 'team'.");
    });

    test.each([401, 403, 500])('a %i on the check warns and does not throw', async (status) => {
        const api: NamespaceApi = {
            getNamespace: async () => { throw httpError(status); },
            registerNamespace: async () => { throw new Error('not called'); },
        };
        const warn = jest.fn();
        expect(await ensureNamespace(api, ORG, warn)).toBe('not-ensured');
        expect(warn).toHaveBeenCalledTimes(1);
    });

    test('no API reachable (an error with no status, as with a placeholder base URL) warns and does not throw', async () => {
        const api: NamespaceApi = {
            getNamespace: async () => { throw new TypeError('fetch failed'); },
            registerNamespace: async () => { throw new Error('not called'); },
        };
        const warn = jest.fn();
        expect(await ensureNamespace(api, ORG, warn)).toBe('not-ensured');
        expect(warn.mock.calls[0][0]).toContain('fetch failed');
    });
});

describe('ensureNamespaces', () => {
    test('each namespace is handled on its own: a failure on one does not stop the next', async () => {
        const have = new Set<string>();
        const { api } = fakeApi(have, (ns) => {
            if (ns === 'org') throw httpError(403, 'forbidden');
            have.add(ns);
        });
        const outcomes = await ensureNamespaces(api, [ORG, { namespace: 'client', specificityRank: 2000 }], jest.fn());
        expect(outcomes).toEqual(['not-ensured', 'registered']);
    });
});
