/**
 * The What's new cards whose control wears a "New" pill (NewPill), one
 * constant per control. A test checks each still names a real card — a typo
 * would hide the pill silently.
 */
export const HINT_CARDS = {
  /** In Production: the "Quick review" label on Review rows. */
  quickReview: "2026-11-21-peek-approve",
  /** Post page: "Copy caption" under the caption (0 uses in its first week). */
  copyCaption: "2026-11-22-publish-kit-on-post",
} as const;
