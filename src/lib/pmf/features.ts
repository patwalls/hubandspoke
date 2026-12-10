/**
 * The feature catalog behind /pmf: which product feature a `usage_events`
 * row or a `content_events` action belongs to.
 *
 * `usage_events.screen` is a route PATTERN (`/[brand]/queue/cross-post`) or a
 * mark (`modal:clip-editor`) written by src/lib/usage/screen.ts, so matching
 * it here is structural string handling, not content analysis.
 *
 * Only marks that mean "the person used it" are mapped. Many marks are
 * passive instrumentation (`home:winners` = the strip was on screen,
 * `production:wait:under-1s` = a timing) and map to null: they still count as
 * the person being active, never as using a feature.
 *
 * A feature with no rows stays in the catalog on purpose: "nobody opened it"
 * is the answer the page exists to give.
 */

export type FeatureGroup = "reporting" | "making" | "shared" | "setup";

export const GROUP_LABEL: Record<FeatureGroup, string> = {
  reporting: "Reporting",
  making: "Making content",
  shared: "Both",
  setup: "Setup & help",
};

export interface Feature {
  key: string;
  label: string;
  group: FeatureGroup;
  /** One line on what counts as using it. */
  what: string;
}

export const FEATURES = [
  // Reporting: looking at how content did.
  { key: "dashboard", label: "Dashboard", group: "reporting", what: "Opened a brand's dashboard" },
  { key: "content-list", label: "Content list", group: "reporting", what: "Opened the Content tab" },
  { key: "formats", label: "Formats", group: "reporting", what: "Opened the Formats tab or a format" },
  { key: "winners", label: "Winners", group: "reporting", what: "Expanded the winners strip, opened a winner or read why it won" },
  { key: "coverage", label: "Coverage", group: "reporting", what: "Opened the coverage page" },
  // Both: used to read results and to do the work.
  { key: "post-page", label: "Post page", group: "shared", what: "Opened one post's page" },
  { key: "notifications", label: "Notifications", group: "shared", what: "Opened the bell or the notifications page" },
  { key: "search", label: "Search", group: "shared", what: "Opened search (⌘K)" },
  // Making content: the production workflow.
  { key: "production", label: "In Production", group: "making", what: "Opened the In Production board" },
  { key: "queue", label: "Idea queue", group: "making", what: "Opened the Queue or one of its format tabs" },
  { key: "my-work", label: "My Work", group: "making", what: "Opened My Work or moved through its cards" },
  { key: "move-work", label: "Status & assigning", group: "making", what: "Changed a post's status or editor" },
  { key: "edit-post", label: "Editing a post", group: "making", what: "Edited a post's fields, draft or media" },
  { key: "triage", label: "Triage ideas", group: "making", what: "Accepted, killed or dismissed an idea" },
  { key: "clip-editor", label: "Clip editor", group: "making", what: "Opened the clip editor or rendered a clip" },
  { key: "design-editor", label: "Design editor", group: "making", what: "Opened the design editor or rendered a design" },
  { key: "cross-post", label: "Cross-posting", group: "making", what: "Opened the cross-post queue or tab, or made a cross-post" },
  { key: "repost", label: "Reposting", group: "making", what: "Opened the repost queue or tab, or made a repost" },
  { key: "newsletters", label: "Newsletters", group: "making", what: "Opened the newsletter drafter" },
  { key: "review", label: "Review handoff", group: "making", what: "Sent a post to review or approved one" },
  { key: "comments", label: "Comments", group: "making", what: "Wrote or resolved a comment" },
  { key: "publish", label: "Publish", group: "making", what: "Opened the Publish tab or used the publish kit" },
  { key: "scheduled", label: "Scheduled", group: "making", what: "Opened the Scheduled tab" },
  { key: "media-download", label: "Media download", group: "making", what: "Downloaded a post's media" },
  // Setup & help.
  { key: "accounts", label: "Accounts", group: "setup", what: "Opened a brand's Accounts pages" },
  { key: "settings", label: "Settings", group: "setup", what: "Opened Settings" },
  { key: "learning-center", label: "Learning Center", group: "setup", what: "Opened a Learning Center page" },
  { key: "whats-new", label: "What's new", group: "setup", what: "Clicked a What's new card or opened the list" },
  { key: "developers", label: "API & MCP", group: "setup", what: "Opened the developers page or made an API key" },
] as const satisfies readonly Feature[];

export type FeatureKey = (typeof FEATURES)[number]["key"];

export const FEATURE_BY_KEY = new Map<FeatureKey, Feature>(FEATURES.map((f) => [f.key, f]));

// First path segments that were recorded as a "brand" before they were added
// to screen.ts's TOP_LEVEL list (the Learning Center lived at /academy first).
const HELP_ROOTS = new Set(["learning-center", "academy"]);

/** The feature a route view belongs to, or null (a page that is no feature). */
function featureForView(screen: string, brand: string | null): FeatureKey | null {
  const [path, query = ""] = screen.split("?");
  const parts = path.split("/").filter(Boolean);
  const tab = new URLSearchParams(query).get("tab");

  if (parts.length === 0) return "dashboard";
  if (parts[0] === "learning-center" || (brand && HELP_ROOTS.has(brand))) return "learning-center";
  if (parts[0] === "settings") return "settings";
  if (parts[0] === "developers") return "developers";
  if (parts[0] === "my-work") return "my-work";
  if (parts[0] === "notifications") return "notifications";
  if (parts[0] === "coverage") return "coverage";
  if (parts[0] !== "[brand]") return null;

  const section = parts[1];
  if (!section) return "dashboard";
  switch (section) {
    case "content":
      if (parts.length === 2) return "content-list";
      if (tab === "cross-post") return "cross-post";
      if (tab === "repost") return "repost";
      return "post-page";
    case "production":
      return "production";
    case "queue":
      if (parts[2] === "cross-post") return "cross-post";
      if (parts[2] === "repost") return "repost";
      if (parts[2] === "newsletters") return "newsletters";
      return "queue";
    case "newsletters":
      return "newsletters";
    case "scheduled":
      return "scheduled";
    case "publish":
      return "publish";
    case "formats":
      return "formats";
    case "accounts":
    case "settings":
    case "cross-post-rules":
      return "accounts";
    default:
      return null;
  }
}

// Marks that mean the person did something, by exact name or `prefix:`.
const MARKS: ReadonlyArray<[match: string, feature: FeatureKey]> = [
  ["modal:clip-editor", "clip-editor"],
  ["clip-editor:", "clip-editor"],
  ["content:edit-clip", "clip-editor"],
  ["modal:design-editor", "design-editor"],
  ["home:winners:", "winners"],
  ["content:why-it-won", "winners"],
  ["notifications:win-open", "winners"],
  ["notifications:bell", "notifications"],
  ["search:", "search"],
  ["my-work:", "my-work"],
  ["handoff:", "review"],
  ["comments:", "comments"],
  ["media:download", "media-download"],
  ["cross-post:", "cross-post"],
  ["publish:", "publish"],
  ["whats-new:click:", "whats-new"],
  ["whats-new:pill:", "whats-new"],
  ["whats-new:open-list", "whats-new"],
  ["developers:", "developers"],
  ["formats:editor-rules:", "formats"],
  // Format page → its ideas in the Queue (format-opens-its-queue M1–M3).
  ["formats:open-queue-tab", "formats"],
  ["formats:open-queue:", "formats"],
  ["formats:skill:from-posts", "formats"],
  // Suggested formats in bulk (posts-find-their-format M3).
  ["formats:suggest:", "formats"],
];

// Marks fired because something was SHOWN, not because the person acted.
// They sit under an active prefix above, so they are named here.
const PASSIVE = new Set(["my-work:next-card", "my-work:next-card:same-source"]);

function featureForMark(mark: string): FeatureKey | null {
  if (PASSIVE.has(mark)) return null;
  for (const [match, feature] of MARKS) {
    if (match.endsWith(":") ? mark.startsWith(match) : mark === match || mark.startsWith(`${match}:`)) {
      return feature;
    }
  }
  return null;
}

/** The feature one `usage_events` row counts toward, or null. */
export function featureForUsage(kind: string, screen: string, brand: string | null = null): FeatureKey | null {
  return kind === "view" ? featureForView(screen, brand) : featureForMark(screen);
}

/**
 * The feature a person's `content_events` action counts toward. Every
 * user-attributed content event is "making content"; this says which part.
 * `tool` is the payload's tool for `tool_action` rows.
 */
export function featureForContentEvent(eventType: string, tool: string | null = null): FeatureKey {
  switch (eventType) {
    case "status_change":
    case "editor_change":
      return "move-work";
    case "killed":
    case "accepted":
    case "cross_post_dismissed":
    case "repost_dismissed":
    case "spoke_dismissed":
      return "triage";
    case "cross_post_created":
      return "cross-post";
    case "repost_created":
      return "repost";
    case "tool_action":
      if (tool === "clip-editor") return "clip-editor";
      if (tool === "design-editor") return "design-editor";
      return "edit-post";
    default:
      // content_changed, item_created and anything added later.
      return "edit-post";
  }
}
