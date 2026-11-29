/**
 * A quiet "New" pill on the control a What's new card is about.
 *
 * The pop-up was seen 83 times by 19 people in two weeks, yet no card's
 * "Try it" was clicked after 10-31, and most features shipped since then were
 * never opened. People dismiss the pop-up and go back to work; what they do
 * see is the screen they work in. So a card can also mark its control in
 * place: a small "New" next to it, until this browser has used it, seen it
 * on enough page visits, or the feature is no longer new.
 *
 * Per browser (localStorage), no server state: a hint that comes back on a
 * second laptop costs nothing, and the usage marks tell the loop whether it
 * landed (`whats-new:pill:<id>` when shown, the control's own mark when used).
 */

/** Visits (10-minute stretches) the pill shows for before it steps away. */
export const HINT_MAX_SIGHTINGS = 3;
/** A sighting within this long of the last one is the same visit. */
export const HINT_SIGHTING_GAP_MS = 10 * 60 * 1000;
/** After this long a feature isn't new anymore, seen or not. */
export const HINT_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

export const HINT_STORAGE_KEY = "whats-new:hints";

export interface HintRecord {
  /** Distinct visits it was shown on. */
  seen: number;
  /** Epoch ms of the last sighting. */
  lastAt: number;
  /** The control was used: never show again. */
  used?: boolean;
}

export type HintState = Record<string, HintRecord>;

/** Keep only well-formed records (localStorage is user-editable / may be stale). */
export function parseHints(raw: string | null): HintState {
  if (!raw) return {};
  try {
    const v: unknown = JSON.parse(raw);
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    const out: HintState = {};
    for (const [id, r] of Object.entries(v as Record<string, unknown>)) {
      if (!r || typeof r !== "object") continue;
      const { seen, lastAt, used } = r as Partial<HintRecord>;
      if (!Number.isFinite(seen) || !Number.isFinite(lastAt)) continue;
      out[id] = { seen: seen as number, lastAt: lastAt as number, ...(used === true ? { used: true } : {}) };
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * Should the pill show for `id` right now? No for a card that doesn't exist
 * (or has no ship date), one that shipped more than two weeks ago, one this
 * browser used, and one already shown on its last allowed visit — but a
 * sighting in the current visit still shows (a re-render or a second row
 * mustn't make it blink away mid-visit).
 */
export function shouldShowHint(state: HintState, id: string, shippedAt: string | undefined, now: number): boolean {
  if (!shippedAt) return false;
  const shipped = Date.parse(shippedAt);
  if (!Number.isFinite(shipped) || shipped > now || now - shipped > HINT_MAX_AGE_MS) return false;
  const r = state[id];
  if (!r) return true;
  if (r.used) return false;
  if (r.seen < HINT_MAX_SIGHTINGS) return true;
  return r.seen === HINT_MAX_SIGHTINGS && now - r.lastAt < HINT_SIGHTING_GAP_MS && r.lastAt <= now;
}

/** State after the pill was shown at `now` (one count per visit). */
export function recordSighting(state: HintState, id: string, now: number): { state: HintState; newVisit: boolean } {
  const r = state[id];
  if (r && r.lastAt <= now && now - r.lastAt < HINT_SIGHTING_GAP_MS) {
    return { state: { ...state, [id]: { ...r, lastAt: now } }, newVisit: false };
  }
  const next: HintRecord = { seen: (r?.seen ?? 0) + 1, lastAt: now, ...(r?.used ? { used: true } : {}) };
  return { state: { ...state, [id]: next }, newVisit: true };
}

/** State after the control was used: the pill is gone for good. */
export function recordUse(state: HintState, id: string, now: number): HintState {
  const r = state[id];
  return { ...state, [id]: { seen: r?.seen ?? 0, lastAt: r?.lastAt ?? now, used: true } };
}
