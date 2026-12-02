import { statusAge } from "@/lib/production/status-age";

/**
 * Where the post stands NOW, on its bell row — post-says-where-it-stands M3.
 *
 * A notification is a snapshot ("Kate mentioned you", 2 days ago); the reader
 * then opens the post just to learn whether it has moved since. The bell row
 * answers that itself: "now Published" when the post moved after the
 * notification, "still in Review · 3d" when it hasn't. Ages use the post
 * page's rule (lib/production/status-age), so the bell, the page and the
 * In Production list never disagree about a stuck post.
 */

export interface BellStatus {
  /** "now Published", "still in Review · 3d", "now Ready To Publish · 2h". */
  label: string;
  /** A hand-off stuck past the waiting threshold (amber, like the list). */
  waiting: boolean;
  /** The post page's tooltip ("In Review since Nov 29 · moved by Kate"), or the status. */
  title: string;
}

export function bellStatus(
  status: string | null | undefined,
  since: string | null | undefined,
  notifiedAt: string,
  now: number = Date.now(),
): BellStatus | null {
  if (!status || !since) return null;
  const sinceMs = new Date(since).getTime();
  const notifiedMs = new Date(notifiedAt).getTime();
  if (!Number.isFinite(sinceMs) || !Number.isFinite(notifiedMs)) return null;
  const age = statusAge(status, since, null, now);
  const name = status === "Review" ? "in Review" : status;
  let label: string;
  if (sinceMs > notifiedMs) {
    // Moved after the notification: the news the reader was going to open it for.
    label = `now ${name}${age ? ` · ${age.label}` : ""}`;
  } else if (age) {
    // Still sitting where it was (only for statuses whose wait means something).
    label = `still ${name} · ${age.label}`;
  } else {
    // Unchanged and finished (Published, Killed, Scheduled…): nothing new to say.
    return null;
  }
  return { label, waiting: age?.waiting ?? false, title: age?.title ?? `In ${status}` };
}
