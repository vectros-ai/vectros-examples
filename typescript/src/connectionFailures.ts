/** How many connection failures in a row a long poll rides out before it gives up. */
const MAX_CONNECTION_FAILURES_IN_A_ROW = 5;

/**
 * Wraps the read of a long poll so that a lost connection costs one poll, not the whole wait: the wrapped read answers
 * `undefined` when the connection failed, and the caller sleeps and polls again until its own deadline.
 *
 * Only an error with NO HTTP status counts as a lost connection. An answer from the API, whatever its status, is thrown at
 * once. More than {@link MAX_CONNECTION_FAILURES_IN_A_ROW} failures in a row are thrown too; any answer starts the count again.
 */
export function ridingOutConnectionFailures<T>(read: () => Promise<T>): () => Promise<T | undefined> {
    let failuresInARow = 0;
    return async () => {
        try {
            const answer = await read();
            failuresInARow = 0;
            return answer;
        } catch (err) {
            const answered = (err as { statusCode?: number } | undefined)?.statusCode !== undefined;
            if (answered || ++failuresInARow > MAX_CONNECTION_FAILURES_IN_A_ROW) throw err;
            return undefined;
        }
    };
}
