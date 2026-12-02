/**
 * The span of a long video a clip idea points at, as the queue's "watch the
 * moment" preview plays it: from the idea's start to its end, then stop.
 *
 * Ideas come from an LLM, so the numbers can be off in ways the player must
 * survive: a negative start, an end before the start, an end past the video.
 */

export interface MomentWindow {
  start: number;
  end: number;
}

/** A moment shorter than this is padded so there is something to watch. */
export const MIN_MOMENT_SEC = 3;

export function momentWindow(startSec: number, endSec: number, durationSec?: number | null): MomentWindow | null {
  if (!Number.isFinite(startSec) || !Number.isFinite(endSec)) return null;
  const dur = durationSec != null && Number.isFinite(durationSec) && durationSec > 0 ? durationSec : null;
  const start = Math.max(0, startSec);
  if (dur != null && start >= dur) return null;
  let end = Math.max(endSec, start + MIN_MOMENT_SEC);
  if (dur != null) end = Math.min(end, dur);
  if (end <= start) return null;
  return { start, end };
}

/** Where playback should (re)start: a press of play outside the moment goes back to its start. */
export function playFrom(currentTime: number, w: MomentWindow): number | null {
  // A hair of slack at the end so a stop that landed just short of `end` still counts as "finished".
  if (currentTime < w.start - 0.25 || currentTime >= w.end - 0.1) return w.start;
  return null;
}

/** The player passed the moment's end: pause it. */
export function pastMoment(currentTime: number, w: MomentWindow): boolean {
  return currentTime >= w.end;
}

/** "0:10–0:26 · 16 s" */
export function momentLabel(w: MomentWindow): string {
  const ts = (s: number) => {
    const t = Math.floor(s);
    const h = Math.floor(t / 3600);
    const m = Math.floor((t % 3600) / 60);
    const sec = String(t % 60).padStart(2, "0");
    return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
  };
  return `${ts(w.start)}–${ts(w.end)} · ${Math.round(w.end - w.start)} s`;
}
