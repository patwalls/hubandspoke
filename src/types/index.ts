import type { PeriodTopPost } from "@/lib/period-top-post";
import type { ChannelSummaryRow } from "@/lib/export-csv";
import type { ViewPrediction } from "@/lib/services/view-predictor";

export interface ProductionItem {
  id: string;
  notionId: string | null;
  youtubeId: string | null;
  youtubeUrl: string | null;
  thumbnail: string | null;
  title: string | null;
  publishedDate: string | null;
  /** Precise publish moment (ISO string). When present, the content view
   *  uses this for sort tie-breaking within a day. */
  publishedAt: string | null;
  /** Operator-entered expected go-live time (ISO string) for a Scheduled
   *  item. Drives the schedule-reconcile matcher's publish-time signal. */
  expectedPublishAt?: string | null;
  /** Set (ISO string) when the reconciler gave up auto-matching a Scheduled
   *  item past its window — surfaces a "needs attention" badge. */
  scheduleNeedsAttentionAt?: string | null;
  /** True when the item was scheduled without a known publish date. The
   *  hourly schedule-nodate-sweep watches it for up to 14 days. */
  scheduledNoDate?: boolean | null;
  status: string | null;
  platform: string[] | null;
  /** Canonical post_type key (youtube_long, instagram_reel, x, …). Populated
   *  from `production_items.post_type`. Null only for legacy "other" items
   *  (SS Case Study, Paid Ad, null-platform rows). */
  postType: string | null;
  /** FK to `accounts`. Populated by the accounts backfill for every item.
   *  Joined account context is on `account`. */
  accountId: string | null;
  /** Joined account summary — platform/handle/displayName shaped for the
   *  UI badge. Populated when the row comes out of queries.ts's joined
   *  item selector. Null while old code paths are still reading the
   *  pre-join shape. */
  account: {
    id: string;
    platform: string;
    handle: string;
    displayName: string | null;
    avatarUrl: string | null;
    brandSlug: string;
    brandLabel: string;
    // Populated by the single-item detail GET (the only surface that
    // renders the simulator card). Optional so list/search queries that
    // don't need them aren't forced to expand their selectors.
    verified?: boolean | null;
    followerCount?: number | null;
    /** Free-text bio / headline (LinkedIn calls this a headline; X calls
     *  it a bio). Used as the subtitle in the social-embed header on the
     *  simulator. Optional — only the single-item detail GET expands it. */
    bio?: string | null;
  } | null;
  format: string | null;
  brand: string;
  campaign: string | null;
  utmCampaign: string | null;
  publishedLink: string | null;
  isExternal: boolean;
  views: number | null;
  likes: number | null;
  comments: number | null;
  clicks: number | null;
  leads: number | null;
  /** Subset of `leads` captured via the HubSpot lead form. SS (native) leads
   *  = leads - hubspotLeads. Null until link-metrics-sync has run. */
  hubspotLeads: number | null;
  ctrFirstHour: number | null;
  apvFirst24Hours: number | null;
  editorEmail: string | null;
  editorName: string | null;
  editorAvatarUrl: string | null;
  editorUserId: string | null;
  viewsEstimated: boolean | null;
  /** "sprout" when views came from Sprout Social; null = SC / estimator. */
  viewsSource?: string | null;
  /** Unique accounts reached — Sprout only. */
  reach?: number | null;
  shares?: number | null;
  lastPerformanceSyncAt: string | null;
  descriptProjectId?: string | null;
  descriptProjectUrl?: string | null;
  descriptCompositionId?: string | null;
  descriptImportedAt?: string | null;
  /** Publish-and-archive state. Drives the "rendering / rendered / failed"
   *  sub-state on the Descript pill and the inline-simulator empty UX. */
  descriptPublishJobId?: string | null;
  descriptPublishedAt?: string | null;
  descriptPublishError?: string | null;
  /** Zernio TikTok draft-to-inbox state. Orthogonal to `status` — tracks
   *  only whether the video was delivered to the creator's TikTok inbox.
   *  idle (null) / sending / scheduled / delivered / failed. */
  zernioPostId?: string | null;
  zernioStatus?: string | null;
  zernioScheduledAt?: string | null;
  zernioSentAt?: string | null;
  zernioError?: string | null;
  /** Original-media gating (computed by the detail GET). `hasWatermarkedMedia`
   *  = this item's own video is a TikTok download; `cleanOriginAvailable` = a
   *  clean original lives up the lineage we can pull/download. */
  hasWatermarkedMedia?: boolean;
  cleanOriginAvailable?: boolean;
  cleanOriginLabel?: string | null;
  pillarContentNotionId?: string | null;
  pillarContentItemId?: string | null;
  /** Title of the pillar production_item (when this row is a clip/repurpose
   *  with `pillarContentItemId` set). Populated by queries that self-join
   *  productionItems. The clip queue surfaces this as a column. */
  pillarContentTitle?: string | null;
  /** Published date of the pillar production_item ("YYYY-MM-DD"). */
  pillarPublishedDate?: string | null;
  sourceType?:
    | "original"
    | "repost"
    | "cross_post"
    | "repurposed"
    | "source_recording"
    | null;
  /** FK to `clip_ideas.id` when this row was promoted from a clip-idea
   *  (sourceType='repurposed' post-consolidation). The triage modal in the
   *  queue fetches the clip-idea on click via this id and renders the
   *  clip-specific UI; absence of this id falls back to the standard
   *  TriageDialog. */
  sourceClipIdeaId?: string | null;
  /** LLM per-clip view estimate from `clip_ideas.estimated_views`. Set only
   *  on rows promoted from a clip idea. NOT shown as Est. Views: it ran ~10×
   *  high on published clips, so the queue uses the history-based predictor
   *  for clip rows too (2026-11-07, see production-report.ts). */
  clipEstimatedViews?: number | null;
  /** Clip-idea rows only: the format's track record on this account — of its
   *  last ≤20 clips, how many beat the account's usual post (lib/clip-odds.ts).
   *  Orders a video's clips in the queue and drives the "why" chip. Null =
   *  fewer than 5 scorable clips. */
  clipOdds?: import("@/lib/clip-odds").FormatOdds | null;
  /** Friendly name + version of the clip-idea algorithm that produced this
   *  row (e.g. "Splice v6"). Computed from `clip_ideas.prompt_version` via
   *  `algorithmLabel()`. Set only on rows promoted from a clip idea. */
  clipAlgorithmLabel?: string | null;
  repostedFromItemId?: string | null;
  mediaS3Bucket?: string | null;
  mediaS3Key?: string | null;
  mediaS3UploadedAt?: string | null;
  mediaSizeBytes?: number | null;
  mediaContentType?: string | null;
  posterS3Key?: string | null;
  /** Presigned GET URL for `posterS3Key`, regenerated server-side on each
   *  detail fetch. Prefer this over `thumbnail` when rendering a cover. */
  posterUrl?: string | null;
  /** Presigned GET URL for the primary archived media (`mediaS3Key`). */
  mediaUrl?: string | null;
  /** Server-computed: whether the cross-post action is available. False
   *  when the source has neither its own Descript composition nor its own
   *  archived media. UI uses this to disable the cross-post button. */
  canCrossPost?: boolean;
  /** Server-computed: whether the repost action is available. Same gate
   *  as `canCrossPost` — both duplicate from the source's own material. */
  canRepost?: boolean;
  /** When `canCrossPost === false`, the specific reason. Today only one
   *  value: the source has no own composition and no archived media,
   *  usually because enrichment couldn't find or download the original. */
  crossPostBlockedReason?: "needs_source_media" | null;
  description?: string | null;
  contentBody?: string | null;
  contentBodyFetchedAt?: string | null;
  contentBodySource?: string | null;
  contentMediaUrl?: string | null;
  authorHandle?: string | null;
  authorDisplayName?: string | null;
  authorFollowerCount?: number | null;
  authorVerified?: boolean | null;
  enrichmentCompletedAt?: string | null;
  enrichmentAttempts?: number | null;
  enrichmentError?: string | null;
  /** Verbatim scroll-stopper opening. Fill paths: clip_idea promotion,
   *  LLM (hook-extract-sweep, short-form only), fallback (title / body),
   *  manual edit. */
  hook?: string | null;
  hookSource?: string | null;
  hookExtractor?: string | null;
  hookExtractedAt?: string | null;
  /** Verbatim burn-in text painted onto the cover/video itself (the bold
   *  overlay sentence above the speaker on a Reel). For "Reel: Repackage
   *  Section w/ Hook" the editor types this into `title` and we mirror it
   *  here on save. Null when the clip has no designed overlay. */
  overlay?: string | null;
  /** One-sentence description of the cover image produced by the vision
   *  sweep. Populated for posts with a posterS3Key. Null until processed. */
  coverDescription?: string | null;
  visionExtractedAt?: string | null;
  predictedViewsSnapshot?: number | null;
  predictedViewsSnapshotAt?: string | null;
  prediction?: ViewPrediction | null;
  /** Slug in the StarterStory short-link pool attached to this post's
   *  auto-DM. NULL = no keyword wired up. */
  shortLinkSlug?: string | null;
  /** Newsletter (Klaviyo) fields. Set only on `post_type='newsletter'`
   *  rows; written by the Klaviyo enricher (preview text, body html) and
   *  the Klaviyo discovery sync (list id) / metrics refresh (recipients).
   *  Surfaced in the Enrichment dialog's Newsletter section. */
  newsletterPreviewText?: string | null;
  newsletterBodyHtml?: string | null;
  newsletterRecipients?: number | null;
  klaviyoListId?: string | null;
  /** Provenance stamp. 'api:create', 'api:repost', 'sync:account-content',
   *  etc. Null on rows created before 2026-05-11. */
  createdVia?: string | null;
  /** Manual operator override: this item was created in Hub & Spoke even
   *  though `createdVia` says otherwise (e.g. published externally then
   *  synced in). Flips the "made in Hub & Spoke" origin filter. */
  hubSpokeOverride?: boolean | null;
  createdAt: string;
  updatedAt: string;
  /** In Production list only: when the item entered its current status (ISO).
   *  See lib/production/waiting. */
  statusSince?: string | null;
  /** In Production list only: open comments left on the post in the last
   *  RECENT_COMMENT_HOURS, newest first. See lib/production/new-comments. */
  recentComments?: RecentComment[];
  /** Review rows of the In Production list: the link the work was handed
   *  back with (lib/production/delivery-link). Absent when there is none. */
  deliveryLink?: import("@/lib/production/delivery-link").DeliveryLink;
}

export interface RecentComment {
  /** ISO time the comment was left. */
  at: string;
  byUserId: string | null;
  /** The commenter's first name, if known. */
  by: string | null;
}

export interface Period {
  label: string;
  start: string;
  end: string;
}

export interface MetricData {
  [rowName: string]: {
    [periodLabel: string]: number;
  };
}

export interface PrimaryRowMeta {
  label: string;
  accountId: string;
  platform: string;
  handle: string;
  postType: string | null;
  avatarUrl: string | null;
  /** Brand this row's account belongs to. Populated from the joined
   *  brands row. Used by the dashboard's "Group by → Brand" mode (most
   *  meaningful on the cross-brand /all view). `brandColor` is a Tailwind
   *  gradient class pair for the initials-fallback avatar chip. */
  brandSlug: string | null;
  brandLabel: string | null;
  brandAvatarUrl: string | null;
  brandColor: string | null;
}

export interface FormatViewBar {
  /** The percentile value (e.g. P75 lifetime views for this format). */
  p: number;
  /** Which percentile (e.g. 0.75). The Content tab labels its column "vs P75"
   *  because it asks for 0.75; the cross-post queue requests 0.60 internally. */
  percentile: number;
  cohortSize: number;
}

/**
 * Fields STRIPPED from report items before they leave the server.
 *
 * The content report ships `items` for the dashboard table — but the full
 * ProductionItem row is ~110 fields including multi-KB text columns
 * (contentBody, newsletterBodyHtml, description…), which made the report
 * payload ~2.7 MB. The report/table UI reads none of these; the DETAIL page
 * (which does) fetches its own full row via /api/production-items/[id].
 *
 * This const is the single source of truth: `ReportItem` is derived from it
 * (so any consumer that touches a stripped field is a COMPILE ERROR — the
 * compiler is the audit), and getContentReport strips exactly these keys at
 * its return boundary. To un-trim a field, delete it here; both the type and
 * the runtime strip follow.
 */
export const REPORT_ITEM_TRIMMED_KEYS = [
  // fat text
  "description",
  "contentBody",
  "contentBodyFetchedAt",
  "contentBodySource",
  "contentMediaUrl",
  "newsletterBodyHtml",
  "newsletterPreviewText",
  "newsletterRecipients",
  "overlay",
  "coverDescription",
  // tool-integration internals (detail-page concerns)
  "descriptProjectId",
  "descriptProjectUrl",
  "descriptCompositionId",
  "descriptImportedAt",
  "descriptPublishJobId",
  "descriptPublishedAt",
  "descriptPublishError",
  "zernioPostId",
  "zernioStatus",
  "zernioScheduledAt",
  "zernioSentAt",
  "zernioError",
  "klaviyoListId",
  // enrichment/vision/prediction plumbing
  "enrichmentError",
  "hookSource",
  "hookExtractor",
  "hookExtractedAt",
  "visionExtractedAt",
  "predictedViewsSnapshot",
  "predictedViewsSnapshotAt",
  // author metadata (detail-page concerns)
  "authorHandle",
  "authorDisplayName",
  "authorFollowerCount",
  "authorVerified",
  // media internals (UI uses thumbnail/posterUrl/mediaUrl)
  "mediaS3Bucket",
  "mediaSizeBytes",
  "mediaContentType",
  "mediaS3UploadedAt",
  // cover sources: the server resolves the one cover the row shows
  // (coverImageUrl) and ships it as `posterUrl` — src/lib/content-list/report-item.ts
  "thumbnail",
  "mediaUrl",
  "mediaS3Key",
  "posterS3Key",
  // detail-page / pipeline fields the list never reads
  "hook",
  "repostedFromItemId",
  "enrichmentCompletedAt",
] as const;

/**
 * `account` is also stripped: the same handful of account objects were being
 * embedded into every one of ~1,200 items (~570 KB of pure duplication).
 * The report instead ships `ContentReportData.accountsById` ONCE and the
 * client rehydrates `item.account` right after fetch (see
 * src/lib/report-hydrate.ts) — components downstream still see the full
 * shape. The legacy matg report route still embeds `account` per item;
 * rehydration passes those through untouched.
 */
export type ReportItem = Omit<
  ProductionItem,
  (typeof REPORT_ITEM_TRIMMED_KEYS)[number] | "account"
> & { account?: ProductionItem["account"] };

export type ReportAccount = NonNullable<ProductionItem["account"]>;

export interface ContentReportData {
  periods: Period[];
  byPlatform: {
    production: MetricData;
    views: MetricData;
    clicks: MetricData;
    leads: MetricData;
    viewsPerPost: MetricData;
  };
  byFormat: {
    production: MetricData;
    views: MetricData;
    leads: MetricData;
    viewsPerPost: MetricData;
  };
  items: ReportItem[];
  /** Each period's most-viewed post, keyed by period label (lib/period-top-post.ts).
   *  The chart tooltip names it; a period with no viewed post has no entry. */
  topPostByPeriod?: Record<string, PeriodTopPost>;
  weekProgress: { day: number; percent: number } | null;
  weekStartDay: number;
  platforms: string[];
  formats: string[];
  showingFormats: boolean;
  weeklyGoal: number | null;
  weeklyViewsGoal: number | null;
  /** Keyed by the row's display label — same label used as the key
   *  inside `byPlatform.*`. When present the UI renders an
   *  AccountBadge instead of the raw text. */
  primaryRowMeta?: Record<string, PrimaryRowMeta>;
  /** Deduplicated account objects, keyed by account id. Items carry only
   *  `accountId`; the client rejoins via rehydrateReportAccounts(). */
  accountsById?: Record<string, ReportAccount>;
  /** Per-(brand, platform, handle) totals for the dashboard's CSV export,
   *  over the same filtered item set as the tables. */
  channelSummary?: ChannelSummaryRow[];
  /** Set by the route when the requested range exceeded the cap for this
   *  granularity and the report starts here instead. */
  clampedStartDate?: string;
  /** Published items / views since the start of the current week, under
   *  every filter except the date range. Feeds the "this week" tiles. */
  thisWeek?: { production: number; views: number };
  /** Per-(format, post_type) P75 view bar (cross-brand, last 90 days).
   *  Used by the Content table's "vs P75" column. Cohort is scoped by
   *  post_type so a tweet isn't compared against a YT short. Formats
   *  with cohort < 10 within the (format, post_type) bucket are
   *  silently absent — no bar means "—" in the UI. */
  formatBars?: Record<string, Record<string, FormatViewBar>>;
  /** Week-over-week pacing comparison, prorated to the elapsed hours
   *  of the current week. `current` = published items / views in
   *  [week_start, now]. `prior` = same window in the prior week —
   *  for production a count; for views, view_snapshots-at-the-
   *  equivalent-moment with current-views fallback per item when no
   *  snapshot exists. `prior` is null only when prior-week bounds
   *  yield no comparable data. */
  weekOverWeek?: {
    production: { current: number; prior: number | null };
    views: { current: number; prior: number | null };
  };
  /** Counts of formats by proven-status for this brand in the rolling
   *  180-day window. Computed independently of the dashboard's date filter
   *  so the headline tile is a stable cross-period signal. */
  provenSummary?: { proven: number; testing: number; stale: number };
}

export interface SyncLog {
  id: string;
  syncType: string;
  status: string;
  itemsFetched: number | null;
  itemsCreated: number | null;
  itemsUpdated: number | null;
  itemsDeleted: number | null;
  errorMessage: string | null;
  startedAt: string;
  completedAt: string | null;
}

export interface Format {
  id: string;
  name: string;
  channels: string[];
  event: string | null;
  instructions: string | null;
  createdAt: string;
  updatedAt: string;
  repurposeTargets?: Format[];
}
