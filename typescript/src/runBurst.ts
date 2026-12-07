/**
 * Judging a burst of run starts against a concurrent-run cap, from what a client can see.
 *
 * A run holds its slot from before its start is answered `200` until after it sent its last output event. The slot is freed some
 * time later, possibly SECONDS before the stream closes, so the end of the stream says nothing about the slot: a run counts as
 * live only up to the arrival of its last output event, less {@link OVERLAP_MARGIN_MS} for uneven delivery.
 */

/** How far before a run's last output an answer must arrive to count as arriving while the run held its slot. */
export const OVERLAP_MARGIN_MS = 1000;

/** The events a run sends only while it holds its slot. */
export function isRunOutput(event: { type?: unknown }): boolean {
    return event.type === 'message.delta' || event.type === 'message.completed';
}

/** One start of a burst. `liveUntil` (the arrival of the last output event) is read only for an admitted start. */
export interface BurstStart {
    admitted: boolean;
    answeredAt: number;
    liveUntil: number;
}

/**
 * - `held`: the cap's worth of runs started, and every start was answered while all of them were live;
 * - `over-admitted`: more runs than the cap were certainly live at once;
 * - `under-admitted`: fewer runs started than the cap allows;
 * - `inconclusive`: a run was not certainly live when every start was answered, so the burst shows neither that the cap held nor
 *   that it broke.
 */
export type BurstVerdict = 'held' | 'over-admitted' | 'under-admitted' | 'inconclusive';

/** Judges starts made while no earlier run was live (all at once, or one after another) against `cap`. */
export function judgeBurst(cap: number, starts: BurstStart[]): BurstVerdict {
    const admitted = starts.filter((s) => s.admitted);
    const stillLive = (run: BurstStart, at: number): boolean => at < run.liveUntil - OVERLAP_MARGIN_MS;
    // when a run is admitted it holds a slot; count it with the runs admitted before it that were certainly still live then
    const overAdmitted = admitted.some((a) =>
        1 + admitted.filter((b) => b !== a && b.answeredAt <= a.answeredAt && stillLive(b, a.answeredAt)).length > cap);
    if (overAdmitted) return 'over-admitted';

    if (admitted.length < Math.min(cap, starts.length)) return 'under-admitted';
    const everyStartSawThemLive = starts.every((s) => admitted.every((run) => stillLive(run, s.answeredAt)));
    return admitted.length <= cap && everyStartSawThemLive ? 'held' : 'inconclusive';
}
