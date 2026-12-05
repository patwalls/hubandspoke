/**
 * The "Copies" chip on a source post's header: where each cross-post of this
 * post stands, at a glance, without opening the Derivatives tab
 * (cross-posts-at-a-glance M1). Pure so the chip and its test share it.
 */

export type CopyState = "live" | "scheduled" | "killed" | "in-progress";

export interface CopyInput {
  id: string;
  status: string | null;
  postType: string | null;
  account: { platform: string } | null;
}

export interface CopyChip {
  id: string;
  label: string;
  state: CopyState;
  /** The raw pipeline status, for the hover title. */
  status: string;
}

const POST_TYPE_LABEL: Record<string, string> = {
  tiktok: "TikTok",
  x: "X",
  threads: "Threads",
  linkedin: "LinkedIn",
  facebook_post: "Facebook",
  instagram_reel: "IG Reel",
  instagram_post: "IG post",
  youtube_shorts: "Shorts",
  youtube_community: "YT post",
  newsletter: "Newsletter",
};

const PLATFORM_LABEL: Record<string, string> = {
  tiktok: "TikTok",
  x: "X",
  threads: "Threads",
  linkedin: "LinkedIn",
  facebook: "Facebook",
  instagram: "Instagram",
  youtube: "YouTube",
};

export function copyLabel(c: Pick<CopyInput, "postType" | "account">): string {
  return (
    (c.postType && POST_TYPE_LABEL[c.postType]) ||
    (c.account && PLATFORM_LABEL[c.account.platform]) ||
    "Copy"
  );
}

export function copyState(status: string | null): CopyState {
  if (status === "Published") return "live";
  if (status === "Scheduled") return "scheduled";
  if (status === "Killed") return "killed";
  return "in-progress";
}

// Not-yet-live copies first: they are the ones a curator still has to act on.
const ORDER: Record<CopyState, number> = {
  "in-progress": 0,
  scheduled: 1,
  live: 2,
  killed: 3,
};

/** Chips in display order; empty when the post has no copies (render nothing). */
export function copyChips(copies: CopyInput[]): CopyChip[] {
  return copies
    .map((c, i) => ({
      chip: {
        id: c.id,
        label: copyLabel(c),
        state: copyState(c.status),
        status: c.status ?? "No status",
      },
      i,
    }))
    .sort((a, b) => ORDER[a.chip.state] - ORDER[b.chip.state] || a.i - b.i)
    .map((x) => x.chip);
}
