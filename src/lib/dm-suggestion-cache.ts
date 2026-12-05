/**
 * The DM-keyword dialog's suggested destination (the post's CTA target + utm,
 * `GET /api/production-items/[id]/suggested-dm-destination`) runs an LLM pick
 * and takes ~4–12 s. This client-side cache lets the post page start that
 * request when the "No DM keyword" chip's popover opens — one step before the
 * dialog — and lets a reopened dialog reuse the answer instead of waiting again.
 *
 * - One in-flight request per post: a second ask while the first is running
 *   gets the same promise.
 * - A suggestion is reused for `TTL_MS` (the caption it was picked from can be
 *   edited, so it doesn't live forever).
 * - A null answer or a failure is not kept: the next ask tries again.
 */

export const DM_SUGGESTION_TTL_MS = 10 * 60_000;

type Fetcher = (itemId: string) => Promise<string | null>;

interface Entry {
  promise: Promise<string | null>;
  at: number;
}

const entries = new Map<string, Entry>();

async function fetchSuggestion(itemId: string): Promise<string | null> {
  const res = await fetch(
    `/api/production-items/${itemId}/suggested-dm-destination`,
  );
  const json = res.ok ? await res.json() : null;
  return json && typeof json.destination === "string" ? json.destination : null;
}

/** The suggested destination for this post, from cache when fresh. Never throws. */
export function getDmSuggestion(
  itemId: string,
  opts: { fetcher?: Fetcher; now?: () => number } = {},
): Promise<string | null> {
  const now = opts.now ?? Date.now;
  const hit = entries.get(itemId);
  if (hit && now() - hit.at < DM_SUGGESTION_TTL_MS) return hit.promise;

  const promise = (opts.fetcher ?? fetchSuggestion)(itemId)
    .catch(() => null)
    .then((value) => {
      // Don't keep a miss: a later ask (or the dialog) tries again.
      if (value == null && entries.get(itemId)?.promise === promise) {
        entries.delete(itemId);
      }
      return value;
    });
  entries.set(itemId, { promise, at: now() });
  return promise;
}

/** Start the request early (fire-and-forget). */
export function prefetchDmSuggestion(itemId: string): void {
  void getDmSuggestion(itemId);
}

/** Tests only. */
export function clearDmSuggestionCache(): void {
  entries.clear();
}
