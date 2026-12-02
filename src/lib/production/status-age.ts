import { WAITING_AFTER_DAYS, WAITING_STATUSES } from "./waiting";

/**
 * How long a post has sat in its current status, said next to the status
 * chip on the post page ("3d", or amber "waiting 5d" once a hand-off is
 * stuck) — post-says-where-it-stands M1.
 *
 * The post page is the most-opened screen, and most opens are reads: people
 * scroll Activity to learn whether anything has moved. The In Production
 * list and the peek already say how long a post has waited; the page itself
 * didn't. Same thresholds as the list's "waiting Nd" tag, so a post never
 * looks stuck on one screen and fine on the other.
 *
 * Shown only for statuses where the wait means something: work in progress
 * (Assigned, On Hold) and the hand-offs (Review, Ready To Publish). Idea is
 * backlog, Scheduled has its own date, Published / Killed are finished —
 * "12d" next to those would be noise.
 */

const AGED_STATUSES: ReadonlySet<string> = new Set([
  "Assigned",
  "On Hold",
  ...WAITING_STATUSES,
]);

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

export interface StatusAge {
  /** "40m", "5h", "3d" — or "waiting 5d" when stuck. */
  label: string;
  /** A hand-off (Review / Ready To Publish) past WAITING_AFTER_DAYS. */
  waiting: boolean;
  /** "In Review since Nov 29 · moved by Kate" — the tooltip. */
  title: string;
}

export function statusAge(
  status: string | null | undefined,
  since: string | null | undefined,
  by: string | null | undefined = null,
  now: number = Date.now(),
): StatusAge | null {
  if (!status || !AGED_STATUSES.has(status) || !since) return null;
  const t = new Date(since).getTime();
  if (!Number.isFinite(t)) return null;
  const ms = Math.max(0, now - t);
  const days = Math.floor(ms / DAY_MS);
  const short =
    ms < HOUR_MS
      ? `${Math.max(1, Math.floor(ms / 60_000))}m`
      : ms < DAY_MS
        ? `${Math.floor(ms / HOUR_MS)}h`
        : `${days}d`;
  const waiting = WAITING_STATUSES.has(status) && days >= WAITING_AFTER_DAYS;
  const date = new Date(t).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
  const first = by?.trim().split(/\s+/)[0];
  return {
    label: waiting ? `waiting ${short}` : short,
    waiting,
    title: `In ${status} since ${date}${first ? ` · moved by ${first}` : ""}`,
  };
}
