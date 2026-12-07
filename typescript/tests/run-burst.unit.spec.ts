/**
 * run-burst.unit.spec.ts: the judge `concurrent-writes.spec.ts` uses for run starts against a cap. Offline: no API, no key.
 */
import { isRunOutput, judgeBurst, OVERLAP_MARGIN_MS, type BurstStart } from '../src/runBurst';

const run = (answeredAt: number, liveUntil: number): BurstStart => ({ admitted: true, answeredAt, liveUntil });
const refused = (answeredAt: number): BurstStart => ({ admitted: false, answeredAt, liveUntil: answeredAt });

describe('judgeBurst', () => {
    test('held: the cap started and every refusal arrived while it was live', () => {
        expect(judgeBurst(1, [run(0, 8000), refused(1000), refused(1200)])).toBe('held');
        expect(judgeBurst(2, [run(0, 8000), run(500, 9000), refused(1000), refused(1200)])).toBe('held');
    });

    test('held: fewer starts than the cap, all admitted and live together', () => {
        expect(judgeBurst(5, [run(0, 8000), run(300, 9000)])).toBe('held');
    });

    test('over-admitted: more runs than the cap were live at once, in any listing order', () => {
        expect(judgeBurst(1, [run(0, 8000), run(1000, 9000), refused(1200)])).toBe('over-admitted');
        expect(judgeBurst(1, [refused(1200), run(1000, 9000), run(0, 8000)])).toBe('over-admitted');
        expect(judgeBurst(2, [run(0, 8000), run(100, 8000), run(200, 8000), refused(300)])).toBe('over-admitted');
    });

    test('over-admitted: an extra run that produced no output still held a slot when it was admitted', () => {
        expect(judgeBurst(1, [run(0, 8000), run(1000, 1000), refused(1200)])).toBe('over-admitted');
    });

    test('over-admitted stays red when a refusal arrived after the runs had finished', () => {
        expect(judgeBurst(1, [run(0, 8000), run(1000, 9000), refused(20_000)])).toBe('over-admitted');
    });

    test('under-admitted: a start was refused although a slot was free', () => {
        expect(judgeBurst(2, [run(0, 8000), refused(100), refused(200)])).toBe('under-admitted');
        expect(judgeBurst(1, [refused(100), refused(200)])).toBe('under-admitted');
    });

    test('inconclusive: an extra run took the slot of one that had finished its output', () => {
        // the second run is answered after the first one's last output; the first one's stream may still be open
        expect(judgeBurst(1, [run(0, 4000), run(4300, 9000), refused(1000)])).toBe('inconclusive');
    });

    test('inconclusive, never held: a start was answered after an admitted run had finished its output', () => {
        expect(judgeBurst(1, [run(0, 4000), refused(6000)])).toBe('inconclusive');
    });

    test('inconclusive: the cap’s worth of runs that never overlapped, with no refusal to show it', () => {
        expect(judgeBurst(2, [run(0, 4000), run(5000, 9000)])).toBe('inconclusive');
    });

    test('inconclusive: a run that produced no output cannot show that it was live', () => {
        expect(judgeBurst(1, [run(0, 0), refused(100)])).toBe('inconclusive');
    });

    test('an answer within the margin of a run’s last output is not counted as overlapping it', () => {
        const last = 5000;
        expect(judgeBurst(1, [run(0, last), refused(last - OVERLAP_MARGIN_MS)])).toBe('inconclusive');
        expect(judgeBurst(1, [run(0, last), refused(last - OVERLAP_MARGIN_MS - 1)])).toBe('held');
        expect(judgeBurst(1, [run(0, last), run(last - OVERLAP_MARGIN_MS, 9000)])).toBe('inconclusive');
        expect(judgeBurst(1, [run(0, last), run(last - OVERLAP_MARGIN_MS - 1, 9000)])).toBe('over-admitted');
    });

    test('the margin is wide enough for uneven delivery: an answer half a second before the last output does not count', () => {
        expect(judgeBurst(1, [run(0, 5000), refused(4500)])).toBe('inconclusive');
        expect(judgeBurst(1, [run(0, 5000), refused(3500)])).toBe('held');
    });

    test('only the output events count as a run being live', () => {
        expect(['message.delta', 'message.completed'].map((type) => isRunOutput({ type }))).toEqual([true, true]);
        expect(['run.started', 'run.completed', 'run.failed', undefined].map((type) => isRunOutput({ type })))
            .toEqual([false, false, false, false]);
    });
});
