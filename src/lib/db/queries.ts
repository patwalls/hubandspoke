import { topPostByPeriod } from "@/lib/period-top-post";
import { db } from "@/lib/db";
import { productionItems, formats, brands, users, accounts, clipIdeas, transcripts, viewSnapshots, contentEvents, contentComments } from "@/lib/db/schema";
import { aliasedTable, getTableColumns } from "drizzle-orm";
import { and, eq, gte, lte, isNotNull, isNull, inArray, notInArray, or, sql, min, type SQL, type Column } from "drizzle-orm";
import {
  parseAccountFilter,
  parseChannelFilter,
  parseMultiFilter,
  splitFormatFilter,
  type MultiFilter,
} from "@/lib/multi-filter";
import { getPresignedGetUrl } from "@/lib/s3";
import { RECENT_COMMENT_HOURS } from "@/lib/production/new-comments";
import type { DeliveryLink } from "@/lib/production/delivery-link";
import { loadDeliveryLinks } from "@/lib/production/delivery-link-query";
import { REVIEW } from "@/lib/handoff/pick";
import { algorithmLabel } from "@/lib/clip-idea-agent";
import {
  getInFlightStatusNames,
  getAllInFlightStatusNames,
} from "@/lib/db/brand-statuses";

// Legacy hard-coded fallback used only when a brand has no rows in
// brand_statuses (e.g. a fresh brand whose seed insert race-lost). The
// per-brand list takes precedence — see `resolveInFlightStatuses` below.
const FALLBACK_PIPELINE_STATUSES = [
  "Ready To Publish",
  "Review",
  "Assigned",
  "Idea",
] as const;

async function resolveInFlightStatuses(brand: string): Promise<string[]> {
  if (brand === "all") {
    const names = await getAllInFlightStatusNames();
    if (names.length > 0) return withIdea(names);
    return [...FALLBACK_PIPELINE_STATUSES];
  }
  const names = await getInFlightStatusNames(brand);
  if (names.length > 0) return withIdea(names);
  return [...FALLBACK_PIPELINE_STATUSES];
}

// "Idea" is the triage queue stage — not a pipeline column in brand_statuses,
// but the same /api/reports/production endpoint feeds both the queue and
// production views. Downstream filters separate them. Without this, the SQL
// filter drops Idea rows and the queue renders empty.
function withIdea(names: string[]): string[] {
  return names.includes("Idea") ? names : [...names, "Idea"];
}

type ProductionItemRow = typeof productionItems.$inferSelect;

// Column subset actually read by mapProductionItem/ProductionItem for
// list views. Excludes large text/blob columns (contentBody,
// newsletterBodyHtml, hook, overlay, description, evergreenReasoning,
// crossPostFitReasoning, etc.) that a brand's full in-flight backlog can
// otherwise balloon into a multi-MB row fetch — see the 2026-09-28 MFM
// incident where an untriaged 3k-row "Idea" backlog full-column-fetched
// past the unstable_cache 2MB ceiling and starved the web dyno's memory.
type ProductionPipelineRow = Pick<
  ProductionItemRow,
  | "id"
  | "notionId"
  | "youtubeId"
  | "youtubeUrl"
  | "thumbnail"
  | "title"
  | "publishedDate"
  | "publishedAt"
  | "status"
  | "platform"
  | "postType"
  | "accountId"
  | "format"
  | "brand"
  | "campaign"
  | "utmCampaign"
  | "publishedLink"
  | "isExternal"
  | "views"
  | "likes"
  | "comments"
  | "clicks"
  | "leads"
  | "hubspotLeads"
  | "ctrFirstHour"
  | "apvFirst24Hours"
  | "editorEmail"
  | "editorName"
  | "editorUserId"
  | "viewsEstimated"
  | "viewsSource"
  | "lastPerformanceSyncAt"
  | "sourceType"
  | "sourceClipIdeaId"
  | "repostedFromItemId"
  | "pillarContentItemId"
  | "posterS3Key"
  | "mediaS3Key"
  | "mediaContentType"
  | "predictedViewsSnapshot"
  | "predictedViewsSnapshotAt"
  | "createdAt"
  | "updatedAt"
>;

type UserExtras = {
  editorUserName?: string | null;
  editorAvatarUrl?: string | null;
  /** Joined-account summary for UI badges. When absent the consumer falls
   *  back to the legacy platform[] string; populated by queries that
   *  already join accounts (detail + list endpoints post-accounts-PR). */
  account?: {
    id: string;
    platform: string;
    handle: string;
    displayName: string | null;
    avatarUrl: string | null;
    brandSlug: string;
    brandLabel: string;
  } | null;
  /** LLM per-clip view estimate (`clip_ideas.estimated_views`). When set,
   *  consumers prefer it over the generic format-based predictor for clip
   *  rows. Populated only by queries that JOIN clip_ideas. */
  clipEstimatedViews?: number | null;
  /** Friendly clip-idea algorithm label (e.g. "Splice v6") computed from
   *  `clip_ideas.prompt_version`. Populated only by queries that JOIN
   *  clip_ideas; null on non-clip rows. */
  clipAlgorithmLabel?: string | null;
  /** Title of the pillar production_item, resolved via self-join on
   *  pillarContentItemId. Surfaced in the clip queue's Pillar column. */
  pillarContentTitle?: string | null;
  /** Published date of the pillar production_item ("YYYY-MM-DD"). */
  pillarPublishedDate?: string | null;
  /** Timestamp of the first `content_changed` event for this item. When
   *  present, used instead of `item.createdAt` so auto-generated items
   *  (clip-idea pipeline) show when work actually started, not when the
   *  automation inserted the row. */
  firstEditAt?: Date | null;
  /** When the item entered its current status (latest status_change to it),
   *  else its created_at. Drives the "waiting 5d" tag (lib/production/waiting). */
  statusSince?: Date | null;
  /** Open comments from the last RECENT_COMMENT_HOURS (lib/production/new-comments). */
  recentComments?: RecentComment[];
  /** Review rows: the link the work was handed back with (lib/production/delivery-link). */
  deliveryLink?: DeliveryLink | null;
};

function mapProductionItem(
  item: ProductionItemRow | ProductionPipelineRow,
  extras: UserExtras = {}
): ProductionItem {
  return {
    id: item.id,
    notionId: item.notionId,
    youtubeId: item.youtubeId,
    youtubeUrl: item.youtubeUrl,
    thumbnail: item.thumbnail,
    title: item.title,
    publishedDate: item.publishedDate,
    publishedAt: item.publishedAt?.toISOString() ?? null,
    status: item.status,
    platform: item.platform as string[] | null,
    postType: item.postType ?? null,
    accountId: item.accountId ?? null,
    account: extras.account ?? null,
    format: item.format,
    brand: item.brand,
    campaign: item.campaign,
    utmCampaign: item.utmCampaign,
    publishedLink: item.publishedLink,
    isExternal: item.isExternal,
    views: item.views,
    likes: item.likes,
    comments: item.comments,
    clicks: item.clicks,
    leads: item.leads,
    hubspotLeads: item.hubspotLeads,
    ctrFirstHour: item.ctrFirstHour ? parseFloat(item.ctrFirstHour) : null,
    apvFirst24Hours: item.apvFirst24Hours
      ? parseFloat(item.apvFirst24Hours)
      : null,
    editorEmail: item.editorEmail,
    editorName: extras.editorUserName ?? item.editorName,
    editorAvatarUrl: extras.editorAvatarUrl ?? null,
    editorUserId: item.editorUserId,
    viewsEstimated: item.viewsEstimated ?? false,
    viewsSource: item.viewsSource ?? null,
    lastPerformanceSyncAt: item.lastPerformanceSyncAt?.toISOString() ?? null,
    sourceType: item.sourceType as
      | "original"
      | "repost"
      | "cross_post"
      | "repurposed",
    sourceClipIdeaId: item.sourceClipIdeaId,
    clipEstimatedViews: extras.clipEstimatedViews ?? null,
    clipAlgorithmLabel: extras.clipAlgorithmLabel ?? null,
    repostedFromItemId: item.repostedFromItemId,
    pillarContentItemId: item.pillarContentItemId,
    pillarContentTitle: extras.pillarContentTitle ?? null,
    pillarPublishedDate: extras.pillarPublishedDate ?? null,
    posterS3Key: item.posterS3Key,
    mediaS3Key: item.mediaS3Key,
    mediaContentType: item.mediaContentType,
    predictedViewsSnapshot: item.predictedViewsSnapshot,
    predictedViewsSnapshotAt:
      item.predictedViewsSnapshotAt?.toISOString() ?? null,
    createdAt: (extras.firstEditAt ?? item.createdAt).toISOString(),
    updatedAt: item.updatedAt.toISOString(),
    ...(extras.statusSince !== undefined
      ? { statusSince: (extras.statusSince ?? item.createdAt).toISOString() }
      : {}),
    ...(extras.recentComments !== undefined ? { recentComments: extras.recentComments } : {}),
    ...(extras.deliveryLink ? { deliveryLink: extras.deliveryLink } : {}),
  };
}

// Presign the given S3 keys (reportCoverKeys: only what a cover can come from)
// in parallel and attach posterUrl / mediaUrl to each item. Failures fall
// through (url stays null); coverImageUrl falls back to `thumbnail`. 1h TTL matches the detail endpoint.
async function attachPresignedCoverUrls(items: ProductionItem[], keys: Set<string>): Promise<void> {
  const urlByKey = new Map<string, string>();
  await Promise.all(
    Array.from(keys).map(async (key) => {
      try {
        urlByKey.set(key, await getPresignedGetUrl(key, 60 * 60));
      } catch {
        /* ignore */
      }
    })
  );
  for (const it of items) {
    it.posterUrl = it.posterS3Key ? urlByKey.get(it.posterS3Key) ?? null : null;
    it.mediaUrl = it.mediaS3Key ? urlByKey.get(it.mediaS3Key) ?? null : null;
  }
}

export async function getWeeklyGoal(brand: string): Promise<number | null> {
  if (brand === "all") {
    // Cross-brand "All" view: sum every enabled brand's goal. Brands with a
    // null goal contribute zero. Returns null if no brand has a goal set.
    const rows = await db
      .select({ weeklyGoal: brands.weeklyGoal })
      .from(brands)
      .where(eq(brands.disabled, false));
    const sum = rows.reduce((acc, r) => acc + (r.weeklyGoal ?? 0), 0);
    return sum > 0 ? sum : null;
  }
  const [row] = await db
    .select({ weeklyGoal: brands.weeklyGoal })
    .from(brands)
    .where(eq(brands.slug, brand))
    .limit(1);
  return row?.weeklyGoal ?? null;
}

export async function getWeeklyViewsGoal(brand: string): Promise<number | null> {
  if (brand === "all") {
    const rows = await db
      .select({ weeklyViewsGoal: brands.weeklyViewsGoal })
      .from(brands)
      .where(eq(brands.disabled, false));
    const sum = rows.reduce((acc, r) => acc + (r.weeklyViewsGoal ?? 0), 0);
    return sum > 0 ? sum : null;
  }
  const [row] = await db
    .select({ weeklyViewsGoal: brands.weeklyViewsGoal })
    .from(brands)
    .where(eq(brands.slug, brand))
    .limit(1);
  return row?.weeklyViewsGoal ?? null;
}

export type BrandSettings = {
  weeklyGoal: number | null;
  weeklyViewsGoal: number | null;
  weekStartDay: WeekStartsOn;
};

export async function getBrandSettings(brand: string): Promise<BrandSettings> {
  if (brand === "all") {
    // Cross-brand "All": sum-of-goals + Sunday week start. Picking one
    // weekStartDay across brands is impossible; default to Sunday (the
    // schema default) — week-keyed UI on /all renders against this.
    const [weeklyGoal, weeklyViewsGoal] = await Promise.all([
      getWeeklyGoal("all"),
      getWeeklyViewsGoal("all"),
    ]);
    return { weeklyGoal, weeklyViewsGoal, weekStartDay: 0 };
  }
  const [row] = await db
    .select({
      weeklyGoal: brands.weeklyGoal,
      weeklyViewsGoal: brands.weeklyViewsGoal,
      weekStartDay: brands.weekStartDay,
    })
    .from(brands)
    .where(eq(brands.slug, brand))
    .limit(1);
  return {
    weeklyGoal: row?.weeklyGoal ?? null,
    weeklyViewsGoal: row?.weeklyViewsGoal ?? null,
    weekStartDay: normalizeWeekStart(row?.weekStartDay),
  };
}

function normalizeWeekStart(value: number | null | undefined): WeekStartsOn {
  if (value == null) return 0;
  const clamped = Math.max(0, Math.min(6, Math.floor(value)));
  return clamped as WeekStartsOn;
}

import { format as formatDate, startOfWeek } from "date-fns";
import {
  buildPeriods,
  findPeriod,
  getWeekProgress,
  type WeekStartsOn,
} from "@/lib/utils/dates";
import type { ContentReportData, MetricData, ProductionItem, RecentComment, ReportItem } from "@/types";
import { reportCoverKeys, slimReportItem } from "@/lib/content-list/report-item";
import { summarizeChannels } from "@/lib/export-csv";
import { fetchFormatViewBars } from "@/lib/services/format-view-bars";
import {
  computeProvenStatusForBrand,
  summarizeProvenStatuses,
} from "@/lib/services/format-proven";

interface ReportParams {
  brand: string;
  startDate: string;
  endDate: string;
  viewType: "weekly" | "daily" | "monthly";
  /** Legacy string filter — kept during the accounts rollout for URL
   *  compatibility. Prefer the three new filters below. */
  platform?: string;
  /** Canonical platform key (`youtube`, `instagram`, …) or "all". Filters
   *  via `accounts.platform` (joined). */
  platformKey?: string;
  /** `accounts.id` or "all". */
  accountId?: string;
  /** Canonical post_type or "all". */
  postType?: string;
  /** "all" or a comma-separated list of `<accountId>|<postType>` channel
   *  keys (see src/lib/multi-filter.ts). Keeps only those exact pairs. */
  channels?: string;
  format: string;
  source: string;
  /** When true, drop items whose format isn't currently "proven" per the
   *  180-day algorithm in `lib/services/format-proven.ts`. */
  provenOnly?: boolean;
  /** Provenance filter via `productionItems.createdVia`:
   *  - "hubandspoke" → anything not stamped `sync:*` (created in this app)
   *  - "synced"      → `sync:*` or NULL (synced from the platform / pre-2026-05-11) */
  origin?: string;
  /** false = aggregates only (the dashboard): no `items` list, no cover
   *  presigning, no P75 bars, no row cap. The dashboard never renders
   *  items, and shipping them made a YTD /all request OOM the web dyno
   *  (R15 + H12, 2026-10-20). The Content tab still asks for items. */
  includeItems?: boolean;
  /** false = skip what only the "this week" tiles read (week-over-week,
   *  this week's totals, the proven summary). The dashboard's "Compare to"
   *  request is a second report over an earlier range and wants only the
   *  per-period numbers. */
  includeTiles?: boolean;
}

// Report rows skip the fat text columns at the DB — they're stripped from
// the payload anyway (REPORT_ITEM_TRIMMED_KEYS), and on a wide range they
// were most of the bytes the web dyno held in memory per request.
const {
  description: _description,
  contentBody: _contentBody,
  newsletterBodyHtml: _newsletterBodyHtml,
  newsletterPreviewText: _newsletterPreviewText,
  coverDescription: _coverDescription,
  overlay: _overlay,
  ...REPORT_ITEM_COLUMNS
} = getTableColumns(productionItems);

/** Item-list cap for includeItems; aggregates are never capped (a silent
 *  cap would make wide-range totals wrong). */
const REPORT_ITEM_LIMIT = 10000;

/**
 * Week-over-week pacing comparison for the Content Command Center
 * KPI cards. Prorated to the hour: if we're 36 hours into this week,
 * the prior-week comparison covers the first 36 hours of the prior
 * week (same brand, same Published/non-deleted filter as the
 * primary KPIs).
 *
 * Production = plain count of items with publishedDate in the window.
 * Views = sum of "views at the equivalent moment of last week" per
 * item — sourced from view_snapshots at the velocity checkpoint
 * nearest to (and not after) the prior anchor. If an item has no
 * snapshot ≤ anchor (sometimes happens when the item was added to
 * Hub & Spoke after the early checkpoints' windows had closed),
 * fall back to productionItems.views — a slight over-count for that
 * row, but the only signal we have. Pat acknowledged the imperfection
 * upfront.
 *
 * Returns `prior: null` when prior-week bounds are degenerate
 * (brand-new install, no Published items in the prior window at all).
 */
async function getWeekOverWeekComparison(args: {
  brand: string;
  weekStartsOn: WeekStartsOn;
}): Promise<NonNullable<ContentReportData["weekOverWeek"]>> {
  const { brand, weekStartsOn } = args;
  const now = new Date();
  // `startOfWeek` honors weekStartsOn 0..6. elapsedMs is how far into
  // the current week we are; prior_anchor sits at the same offset in
  // the prior week.
  const weekStart = startOfWeek(now, { weekStartsOn });
  const elapsedMs = now.getTime() - weekStart.getTime();
  const priorWeekStart = new Date(weekStart.getTime() - 7 * 24 * 60 * 60 * 1000);
  const priorAnchor = new Date(priorWeekStart.getTime() + elapsedMs);
  // ISO strings for all timestamp params — postgres.js doesn't accept
  // raw Date objects through drizzle's `sql` template tag.
  const weekStartIso = weekStart.toISOString();
  const nowIso = now.toISOString();
  const priorWeekStartIso = priorWeekStart.toISOString();
  const priorAnchorIso = priorAnchor.toISOString();

  const brandFilter = brand === "all" ? sql`true` : sql`pi.brand = ${brand}`;

  // Production: hourly precision via published_at (timestamptz). Fall
  // back to published_date::timestamptz for legacy rows that only have
  // the date column set. The COALESCE lets us count both modern (hour-
  // accurate) and legacy (day-bucketed) items in the same window.
  const productionRows = (await db.execute(sql`
    SELECT
      (
        SELECT COUNT(*) FROM production_items pi
        WHERE ${brandFilter}
          AND pi.status = 'Published'
          AND pi.deleted_at IS NULL
          AND COALESCE(pi.published_at, pi.published_date::timestamptz) IS NOT NULL
          AND COALESCE(pi.published_at, pi.published_date::timestamptz) >= ${weekStartIso}::timestamptz
          AND COALESCE(pi.published_at, pi.published_date::timestamptz) <= ${nowIso}::timestamptz
      )::int AS current_production,
      (
        SELECT COUNT(*) FROM production_items pi
        WHERE ${brandFilter}
          AND pi.status = 'Published'
          AND pi.deleted_at IS NULL
          AND COALESCE(pi.published_at, pi.published_date::timestamptz) IS NOT NULL
          AND COALESCE(pi.published_at, pi.published_date::timestamptz) >= ${priorWeekStartIso}::timestamptz
          AND COALESCE(pi.published_at, pi.published_date::timestamptz) <= ${priorAnchorIso}::timestamptz
      )::int AS prior_production
  `)) as unknown as Array<{
    current_production: number;
    prior_production: number;
  }>;
  const productionCounts = productionRows[0] ?? {
    current_production: 0,
    prior_production: 0,
  };

  // Views: same hourly-precision publication window as production.
  // Current = sum of pi.views in [week_start, now]. Prior uses the
  // LATERAL join to pull each item's snapshot nearest the anchor,
  // falling back to pi.views when no snapshot exists ≤ anchor (rows
  // synced late and missed early checkpoints). The
  // idx_view_snapshots_item_taken index covers the lookup.
  const viewsRows = (await db.execute(sql`
    SELECT
      (
        SELECT COALESCE(SUM(pi.views), 0)::bigint FROM production_items pi
        WHERE ${brandFilter}
          AND pi.status = 'Published'
          AND pi.deleted_at IS NULL
          AND COALESCE(pi.published_at, pi.published_date::timestamptz) IS NOT NULL
          AND COALESCE(pi.published_at, pi.published_date::timestamptz) >= ${weekStartIso}::timestamptz
          AND COALESCE(pi.published_at, pi.published_date::timestamptz) <= ${nowIso}::timestamptz
      ) AS current_views,
      (
        SELECT COALESCE(SUM(
          COALESCE(latest_snapshot.views, pi.views, 0)
        ), 0)::bigint
        FROM production_items pi
        LEFT JOIN LATERAL (
          SELECT vs.views
          FROM view_snapshots vs
          WHERE vs.production_item_id = pi.id
            AND vs.taken_at <= ${priorAnchorIso}::timestamptz
          ORDER BY vs.taken_at DESC
          LIMIT 1
        ) latest_snapshot ON TRUE
        WHERE ${brandFilter}
          AND pi.status = 'Published'
          AND pi.deleted_at IS NULL
          AND COALESCE(pi.published_at, pi.published_date::timestamptz) IS NOT NULL
          AND COALESCE(pi.published_at, pi.published_date::timestamptz) >= ${priorWeekStartIso}::timestamptz
          AND COALESCE(pi.published_at, pi.published_date::timestamptz) <= ${priorAnchorIso}::timestamptz
      ) AS prior_views
  `)) as unknown as Array<{
    current_views: string | number;
    prior_views: string | number;
  }>;
  const viewsCounts = viewsRows[0] ?? { current_views: 0, prior_views: 0 };
  const currentViews = Number(viewsCounts.current_views ?? 0);
  const priorViews = Number(viewsCounts.prior_views ?? 0);

  // `prior: null` only when the prior-week window genuinely has zero
  // signal (brand-new brand, no Published items at all). Otherwise
  // show the comparison even if it's 0 — that's a real data point.
  const priorWindowEmpty =
    productionCounts.prior_production === 0 && priorViews === 0;

  return {
    production: {
      current: productionCounts.current_production,
      prior: priorWindowEmpty ? null : productionCounts.prior_production,
    },
    views: {
      current: currentViews,
      prior: priorWindowEmpty ? null : priorViews,
    },
  };
}

/** `col IN (…)` for include mode; for exclude mode `col IS NULL OR col NOT
 *  IN (…)` — a bare NOT IN would also drop rows where the column is NULL. */
function multiFilterSql(col: Column, f: MultiFilter): SQL {
  return f.mode === "include"
    ? inArray(col, f.items)
    : or(isNull(col), notInArray(col, f.items))!;
}

/** The Format filter, where NO_FORMAT stands for posts with no format
 *  (a plain IN would match the literal "(No Format)" and find nothing). */
function formatFilterSql(f: MultiFilter): SQL {
  const col = productionItems.format;
  const { names, none } = splitFormatFilter(f);
  if (f.mode === "include") {
    const conds: SQL[] = [];
    if (names.length) conds.push(inArray(col, names));
    if (none) conds.push(isNull(col));
    return or(...conds)!;
  }
  const keep = names.length ? or(isNull(col), notInArray(col, names))! : sql`true`;
  return none ? and(keep, isNotNull(col))! : keep;
}

/** Include: any of `conds`. Exclude: none of them (NULL-safe). */
function anyOrNoneSql(mode: MultiFilter["mode"], conds: SQL[]): SQL {
  const any = or(...conds)!;
  return mode === "include" ? any : sql`NOT COALESCE(${any}, false)`;
}

/** WHERE clauses for the dashboard's multi-select filters (Account,
 *  Platform, Post type, Channels, Format, Source). Each value is "all", an
 *  include list or a `!`-prefixed exclude list (src/lib/multi-filter.ts);
 *  filters are AND'd together. Shared by getContentReport and the legacy
 *  /api/reports/matg route so the two can't drift. */
export function reportFilterConditions(f: {
  accountId?: string;
  platformKey?: string;
  postType?: string;
  channels?: string;
  format?: string;
  source?: string;
}): SQL[] {
  const out: SQL[] = [];
  const accountIds = parseAccountFilter(f.accountId);
  if (accountIds) out.push(multiFilterSql(productionItems.accountId, accountIds));
  const platformKeys = parseMultiFilter(f.platformKey);
  if (platformKeys) out.push(multiFilterSql(accounts.platform, platformKeys));
  const postTypes = parseMultiFilter(f.postType);
  if (postTypes) out.push(multiFilterSql(productionItems.postType, postTypes));
  const formatNames = parseMultiFilter(f.format);
  if (formatNames) out.push(formatFilterSql(formatNames));
  const channels = parseChannelFilter(f.channels);
  if (channels) {
    out.push(
      anyOrNoneSql(
        channels.mode,
        channels.channels.map(
          (c) =>
            and(
              eq(productionItems.accountId, c.accountId),
              c.postType
                ? eq(productionItems.postType, c.postType)
                : isNull(productionItems.postType)
            )!
        )
      )
    );
  }
  // Source classifies by sourceType (original / repurposed / cross_post /
  // repost). NULL is treated as "original" since that's the historical
  // default. Unknown values are ignored.
  const sources = parseMultiFilter(f.source);
  const sourceItems = sources?.items.filter((v) =>
    ["original", "repurposed", "repost", "cross_post"].includes(v)
  );
  if (sources && sourceItems?.length) {
    out.push(
      anyOrNoneSql(
        sources.mode,
        sourceItems.map((v) =>
          v === "original"
            ? sql`(${productionItems.sourceType} IS NULL OR ${productionItems.sourceType} = 'original')`
            : eq(productionItems.sourceType, v)
        )
      )
    );
  }
  return out;
}

export async function getContentReport(
  params: ReportParams
): Promise<ContentReportData> {
  const {
    brand,
    startDate,
    endDate,
    viewType,
    platform,
    platformKey,
    accountId,
    postType,
    channels,
    format,
    source,
    provenOnly,
    origin,
    includeItems = true,
    includeTiles = true,
  } = params;

  const { weeklyGoal, weeklyViewsGoal, weekStartDay } = await getBrandSettings(brand);

  // Build periods
  const periods = buildPeriods(
    new Date(startDate + "T00:00:00"),
    new Date(endDate + "T00:00:00"),
    viewType,
    weekStartDay
  );

  // Build query conditions — scoped to the requested brand. `brand="all"`
  // is the cross-brand sentinel used by the /all view; we drop the brand
  // predicate but keep every other filter (status, dates, etc.) intact so
  // the same page renders unchanged for one brand or all.
  // Every filter except the date range goes into `conditions`; the range is
  // added at the item query so the "this week" tiles can reuse the rest.
  const conditions = [
    isNotNull(productionItems.publishedDate),
    eq(productionItems.status, "Published"),
    sql`(${productionItems.accountId} IS NOT NULL OR ${productionItems.sourceType} = 'source_recording')`,
    isNull(productionItems.deletedAt),
  ];
  if (brand !== "all") {
    conditions.unshift(eq(productionItems.brand, brand));
  }

  // Account / platform / post type / channels / format / source — all
  // multi-select lists. See reportFilterConditions.
  conditions.push(
    ...reportFilterConditions({ accountId, platformKey, postType, channels, format, source })
  );
  // Legacy string filter, retained for URL back-compat.
  if (platform && platform !== "all") {
    conditions.push(
      sql`${productionItems.platform}::jsonb @> ${JSON.stringify([platform])}::jsonb`
    );
  }

  // Proven-format status for this brand. Computed off the same 180-day
  // window regardless of the dashboard's date filter — the headline tile
  // should not flicker as the user scrubs date ranges. For `brand="all"`
  // we skip the per-brand computation; the cross-brand view doesn't show
  // a proven tile.
  const provenByName = brand === "all" || (!includeTiles && !provenOnly)
    ? null
    : await computeProvenStatusForBrand(brand);
  const provenSummary = provenByName
    ? summarizeProvenStatuses(provenByName.values())
    : undefined;

  if (provenOnly && provenByName) {
    const provenNames = Array.from(provenByName.entries())
      .filter(([, s]) => s.isProven)
      .map(([name]) => name);
    if (provenNames.length === 0) {
      conditions.push(sql`false`);
    } else {
      conditions.push(inArray(productionItems.format, provenNames));
    }
  }

  // Origin filter — "made in Hub & Spoke" vs "synced from the platform".
  // Three ORed signals for hubandspoke:
  //   (a) `createdVia` is stamped non-sync — definitive (post-2026-05-11
  //       every insert site stamps this, so new work is always accurate).
  //   (b) `sourceType IN ('repost','cross_post','repurposed')` — best-effort
  //       fallback for pre-2026-05-11 rows where `createdVia` is NULL.
  //   (c) `repostedFromItemId/pillarContentItemId IS NOT NULL` — FK-proven
  //       H&S structural relationships, catches derivatives regardless of
  //       sourceType / createdVia vintage.
  //   (d) `hubSpokeOverride = true` — manual operator override for items
  //       published externally then synced in from the platform API.
  //
  // Known false-positive risk on (b): three retroactive-classification
  // scripts can stamp those source types on rows that were originally
  // synced (backfill-repost-classification.mjs, migrate-crosspost-formats.mjs,
  // migrate-source-type-consolidation.mjs Phase 3). For MATG ≤Feb-May 2026
  // the affected universe is <10 rows total — accepted as the cost of
  // surfacing pre-rollout H&S creations until (and if) we backfill
  // `createdVia` directly.
  if (origin === "hubandspoke") {
    conditions.push(
      sql`(
        (${productionItems.createdVia} IS NOT NULL AND ${productionItems.createdVia} NOT LIKE 'sync:%')
        OR ${productionItems.sourceType} IN ('repost', 'cross_post', 'repurposed')
        OR ${productionItems.repostedFromItemId} IS NOT NULL
        OR ${productionItems.pillarContentItemId} IS NOT NULL
        OR ${productionItems.hubSpokeOverride} = true
      )`
    );
  } else if (origin === "synced") {
    conditions.push(
      sql`(
        ${productionItems.hubSpokeOverride} IS NOT TRUE
        AND (
          ${productionItems.createdVia} LIKE 'sync:%'
          OR (
            ${productionItems.createdVia} IS NULL
            AND (${productionItems.sourceType} IS NULL OR ${productionItems.sourceType} = 'original')
            AND ${productionItems.repostedFromItemId} IS NULL
            AND ${productionItems.pillarContentItemId} IS NULL
          )
        )
      )`
    );
  }

  // Join accounts+brands so each item carries a shaped `account` for the
  // UI's AccountBadge. Falls back to null when an item predates the
  // accounts backfill (shouldn't happen in practice; kept defensive).
  const rowsQuery = db
    .select({
      item: REPORT_ITEM_COLUMNS,
      accountId: accounts.id,
      accountPlatform: accounts.platform,
      accountHandle: accounts.handle,
      accountDisplayName: accounts.displayName,
      accountAvatarUrl: accounts.avatarUrl,
      accountBrandSlug: brands.slug,
      accountBrandLabel: brands.label,
      accountBrandAvatarUrl: brands.avatarUrl,
      accountBrandColor: brands.color,
    })
    .from(productionItems)
    .leftJoin(accounts, eq(accounts.id, productionItems.accountId))
    .leftJoin(brands, eq(brands.id, accounts.brandId))
    .where(
      and(
        ...conditions,
        gte(productionItems.publishedDate, startDate),
        lte(productionItems.publishedDate, endDate),
      )
    );
  const rows = includeItems ? await rowsQuery.limit(REPORT_ITEM_LIMIT) : await rowsQuery;
  // The omitted fat columns are undefined here; mapProductionItem passes
  // them through and the payload strips them.
  const items = rows.map((r) => r.item as ProductionItemRow);
  const accountByItemId = new Map(
    rows
      .filter((r) => r.accountId)
      .map((r) => [
        r.item.id,
        {
          id: r.accountId!,
          platform: r.accountPlatform!,
          handle: r.accountHandle!,
          displayName: r.accountDisplayName,
          avatarUrl: r.accountAvatarUrl ?? null,
          brandSlug: r.accountBrandSlug!,
          brandLabel: r.accountBrandLabel!,
        },
      ])
  );

  // Primary rows are now keyed by (account handle, post_type) instead of
  // the legacy platform string. Each row carries a shaped meta record so
  // the dashboard can render `[icon] @handle · PostType` in place of
  // "Instagram Reel" / "X (Pat Walls)" labels. An accounts-rollout win.
  type PrimaryRowMeta = {
    label: string;
    accountId: string;
    platform: string;
    handle: string;
    postType: string | null;
    avatarUrl: string | null;
    brandSlug: string | null;
    brandLabel: string | null;
    brandAvatarUrl: string | null;
    brandColor: string | null;
  };
  const primaryRowMetaByKey = new Map<string, PrimaryRowMeta>();
  const itemToRowKey = new Map<string, string>();

  // Short-form labels per canonical post_type, matching the UI's
  // POST_TYPE_SHORT_LABEL. Inlined here to avoid a server → lib/ client
  // dependency; keep in sync.
  const postTypeShort: Record<string, string> = {
    youtube_long: "Long",
    youtube_shorts: "Short",
    youtube_community: "Community",
    instagram_reel: "Reel",
    instagram_post: "Post",
    instagram_story: "Story",
    x: "Post",
    tiktok: "Video",
    linkedin: "Post",
    threads: "Post",
    newsletter: "Issue",
  };
  const platformHasMultipleTypes = (p: string): boolean =>
    p === "youtube" || p === "instagram";

  // First pass: collect all unique (handle, platform) pairs to detect multi-platform accounts
  const handlePlatformCombos = new Map<string, Set<string>>();
  for (const r of rows) {
    if (!r.accountId || !r.accountHandle || !r.accountPlatform) continue;
    const handleKey = r.accountHandle;
    if (!handlePlatformCombos.has(handleKey)) {
      handlePlatformCombos.set(handleKey, new Set());
    }
    handlePlatformCombos.get(handleKey)!.add(r.accountPlatform);
  }

  for (const r of rows) {
    if (!r.accountId || !r.accountHandle || !r.accountPlatform) continue;
    const pt = r.item.postType ?? null;
    // Key by the concrete account id (not platform|handle) so two brands that
    // happen to share a handle never collapse into one row — required for the
    // "Group by → Brand" split on the cross-brand /all view.
    const key = `${r.accountId}|${pt ?? ""}`;
    itemToRowKey.set(r.item.id, key);
    if (!primaryRowMetaByKey.has(key)) {
      // Build label: account appears on multiple platforms → include platform suffix
      const accountPlatforms = handlePlatformCombos.get(r.accountHandle)!;
      let label: string;
      if (pt && platformHasMultipleTypes(r.accountPlatform)) {
        // YouTube/Instagram have multiple post types: show the type
        label = `@${r.accountHandle} · ${postTypeShort[pt] ?? pt}`;
      } else if (accountPlatforms.size > 1) {
        // Account on multiple platforms: add platform name for clarity
        const platformLabel = r.accountPlatform.charAt(0).toUpperCase() + r.accountPlatform.slice(1);
        label = `@${r.accountHandle} · ${platformLabel}`;
      } else {
        // Single platform: just show @handle
        label = `@${r.accountHandle}`;
      }
      primaryRowMetaByKey.set(key, {
        label,
        accountId: r.accountId,
        platform: r.accountPlatform,
        handle: r.accountHandle,
        postType: pt,
        avatarUrl: r.accountAvatarUrl ?? null,
        brandSlug: r.accountBrandSlug ?? null,
        brandLabel: r.accountBrandLabel ?? null,
        brandAvatarUrl: r.accountBrandAvatarUrl ?? null,
        brandColor: r.accountBrandColor ?? null,
      });
    }
  }

  // Keep `allPlatforms` around too — still used for the FilterPills
  // "Platform" picker (legacy-string values). Drops in a follow-up once
  // the filter swaps to account ids.
  const allPlatforms = new Set<string>();
  const allFormats = new Set<string>();

  items.forEach((item) => {
    const platforms = item.platform as string[] | null;
    platforms?.forEach((p) => allPlatforms.add(p));
    if (item.format) allFormats.add(item.format);
  });

  // Also include brand-scoped format names (pillar + repurposed) from the formats table
  const dbFormats = await db
    .select({ name: formats.name })
    .from(formats)
    .where(eq(formats.brand, brand));
  dbFormats.forEach((f) => allFormats.add(f.name));

  const platformList = Array.from(allPlatforms).sort();
  const formatList = Array.from(allFormats).sort();

  // Determine if we show platforms or formats in the primary table
  const showingFormats = platform !== "all" && format === "all";

  // Rows: either per-(account, post_type) (label) or per-format.
  const primaryRowMetaList = Array.from(primaryRowMetaByKey.values()).sort(
    (a, b) => a.label.localeCompare(b.label)
  );
  let primaryRows: string[];
  if (showingFormats) {
    primaryRows = [...formatList];
    if (items.some((i) => !i.format)) primaryRows.push("(No Format)");
  } else {
    primaryRows = primaryRowMetaList.map((m) => m.label);
  }
  // Expose the meta map (keyed by row label) so the UI can render an
  // icon + handle badge for each row.
  const primaryRowMeta: Record<string, PrimaryRowMeta> = Object.fromEntries(
    primaryRowMetaList.map((m) => [m.label, m])
  );

  // Initialize metric data structures
  const initMetricData = (rows: string[]): MetricData => {
    const data: MetricData = {};
    rows.forEach((row) => {
      data[row] = {};
      periods.forEach((p) => {
        data[row][p.label] = 0;
      });
    });
    return data;
  };

  // Primary table (by platform or by format when a platform is selected)
  const primaryProduction = initMetricData(primaryRows);
  const primaryViews = initMetricData(primaryRows);
  const primaryClicks = initMetricData(primaryRows);
  const primaryLeads = initMetricData(primaryRows);

  // Format table (always by format)
  const formatRows = [...formatList];
  if (items.some((i) => !i.format)) formatRows.push("(No Format)");

  const formatProduction = initMetricData(formatRows);
  const formatViews = initMetricData(formatRows);
  const formatLeads = initMetricData(formatRows);

  // Aggregate data
  items.forEach((item) => {
    if (!item.publishedDate) return;
    const period = findPeriod(item.publishedDate, periods);
    if (!period) return;

    const views = item.views || 0;
    const clicks = item.clicks || 0;
    const leads = item.leads || 0;

    // Primary table aggregation
    if (showingFormats) {
      const formatKey = item.format || "(No Format)";
      if (primaryProduction[formatKey]) {
        primaryProduction[formatKey][period.label] += 1;
        primaryViews[formatKey][period.label] += views;
        primaryClicks[formatKey][period.label] += clicks;
        primaryLeads[formatKey][period.label] += leads;
      }
    } else {
      // Resolve the row label from the item's composite account key.
      // Skip if the item predates the accounts backfill (no account FK).
      const rowKey = itemToRowKey.get(item.id);
      const label = rowKey ? primaryRowMetaByKey.get(rowKey)?.label : null;
      if (label && primaryProduction[label]) {
        primaryProduction[label][period.label] += 1;
        primaryViews[label][period.label] += views;
        primaryClicks[label][period.label] += clicks;
        primaryLeads[label][period.label] += leads;
      }
    }

    // Format table aggregation (always)
    const fKey = item.format || "(No Format)";
    if (formatProduction[fKey]) {
      formatProduction[fKey][period.label] += 1;
      formatViews[fKey][period.label] += views;
      formatLeads[fKey][period.label] += leads;
    }
  });

  // Each period's most-viewed post, for the chart tooltip — same items and
  // same period bucketing as the numbers above.
  const topPostByPeriodLabel = topPostByPeriod(
    items.map((item) => ({
      id: item.id,
      title: item.title,
      views: item.views,
      viewsEstimated: item.viewsEstimated,
      handle: accountByItemId.get(item.id)?.handle ?? null,
      periodLabel: item.publishedDate ? (findPeriod(item.publishedDate, periods)?.label ?? null) : null,
    }))
  );

  // Calculate views per post
  const calcViewsPerPost = (
    production: MetricData,
    views: MetricData
  ): MetricData => {
    const result: MetricData = {};
    Object.keys(production).forEach((row) => {
      result[row] = {};
      Object.keys(production[row]).forEach((period) => {
        const count = production[row][period];
        const v = views[row][period];
        result[row][period] = count > 0 ? Math.round(v / count) : 0;
      });
    });
    return result;
  };

  const primaryViewsPerPost = calcViewsPerPost(primaryProduction, primaryViews);
  const formatViewsPerPost = calcViewsPerPost(formatProduction, formatViews);

  const channelSummary = summarizeChannels(
    items.map((it) => ({ ...it, account: accountByItemId.get(it.id) ?? null }))
  );

  const mappedItems: ProductionItem[] = includeItems
    ? items.map((it) =>
        mapProductionItem(it, { account: accountByItemId.get(it.id) ?? null })
      )
    : [];
  await attachPresignedCoverUrls(mappedItems, reportCoverKeys(mappedItems));
  // Strip the heavyweight/detail-only fields before the payload leaves the
  // server — this is what took the report response from ~2.7 MB to a fraction.
  // REPORT_ITEM_TRIMMED_KEYS is also the source of the ReportItem type, so a
  // consumer reading a stripped field fails to compile rather than at runtime.
  // Slim per-row shape + one resolved cover per row (src/lib/content-list/report-item.ts).
  const reportItems: ReportItem[] = mappedItems.map(slimReportItem);
  const accountsById: NonNullable<ContentReportData["accountsById"]> = {};
  for (const it of mappedItems) {
    if (it.account && !accountsById[it.account.id]) accountsById[it.account.id] = it.account;
  }

  // Per-format P75 view bars over the last 90 days — used to render the
  // "vs P75" column on the Content table. Cross-brand cohort by design;
  // shares its definition with the cross-post candidate finder.
  const formatBars = includeItems ? await fetchFormatViewBars() : undefined;

  // Week-over-week pacing data for the KPI cards. Brand-scoped (not
  // affected by the platform/account/format filters above — those filters
  // are for the chart breakdowns, not the "are we tracking ahead or
  // behind last week?" tile). Fire in parallel with the rest of the
  // page; latency is dominated by the LATERAL snapshot join, ~few hundred
  // ms at typical scale.
  const weekOverWeek = includeTiles
    ? await getWeekOverWeekComparison({ brand, weekStartsOn: weekStartDay })
    : undefined;

  // "This week" tiles: the current week under the page's filters, whatever
  // the date range or granularity (summing the table's last column made the
  // tile show a whole month on Monthly, or a stale week on "Last quarter").
  const thisWeekStart = formatDate(
    startOfWeek(new Date(), { weekStartsOn: weekStartDay as WeekStartsOn }),
    "yyyy-MM-dd"
  );
  const thisWeek = includeTiles ? await (async () => {
    const [thisWeekRow] = await db
      .select({
        production: sql<number>`count(*)::int`,
        views: sql<number>`coalesce(sum(${productionItems.views}), 0)::bigint`,
      })
      .from(productionItems)
      .leftJoin(accounts, eq(accounts.id, productionItems.accountId))
      .where(and(...conditions, gte(productionItems.publishedDate, thisWeekStart)));
    return {
      production: Number(thisWeekRow?.production ?? 0),
      views: Number(thisWeekRow?.views ?? 0),
    };
  })() : undefined;

  return {
    periods,
    byPlatform: {
      production: primaryProduction,
      views: primaryViews,
      clicks: primaryClicks,
      leads: primaryLeads,
      viewsPerPost: primaryViewsPerPost,
    },
    byFormat: {
      production: formatProduction,
      views: formatViews,
      leads: formatLeads,
      viewsPerPost: formatViewsPerPost,
    },
    items: reportItems,
    topPostByPeriod: topPostByPeriodLabel,
    accountsById,
    channelSummary,
    weekProgress: getWeekProgress(weekStartDay),
    weekStartDay,
    platforms: platformList,
    formats: formatList,
    showingFormats,
    weeklyGoal,
    weeklyViewsGoal,
    // New metadata consumed by the UI to render `[icon] @handle · Type`
    // row labels in place of raw platform strings.
    primaryRowMeta,
    formatBars,
    weekOverWeek,
    thisWeek,
    provenSummary,
  };
}

/**
 * An Idea row the queue's "Last 30 days" view can show: created since the
 * cutoff, or first edited since it (the client's age is `firstEditAt ??
 * createdAt`, lib/queue-age.ts) — a superset, so the client filter still has
 * the final say.
 */
function ideaEditedSince(cutoff: Date): SQL {
  return sql`exists (select 1 from ${contentEvents} where ${contentEvents.contentItemId} = ${productionItems.id} and ${contentEvents.eventType} = 'content_changed' and ${contentEvents.createdAt} >= ${cutoff.toISOString()}::timestamptz)`;
}

/** Older Idea rows a recent-only report left out, counted the way the queue's
 *  tabs slice them (lib/queue-age.ts → olderHiddenFromCounts). */
export interface OlderIdeaCounts {
  total: number;
  /** Every older triage Idea row, by `format` (the All tab's format filter). */
  byFormat: Record<string, number>;
  /** Older clip-idea rows (repurposed + source_clip_idea_id), by format (the clip tabs). */
  clipByFormat: Record<string, number>;
}

export async function countOlderIdeasByFormat(brand: string, cutoff: Date): Promise<OlderIdeaCounts> {
  const isClip = sql<boolean>`(${productionItems.sourceType} = 'repurposed' and ${productionItems.sourceClipIdeaId} is not null)`;
  const rows = await db
    .select({
      format: productionItems.format,
      clip: isClip,
      n: sql<number>`count(*)::int`,
    })
    .from(productionItems)
    .where(
      and(
        ...(brand === "all" ? [] : [eq(productionItems.brand, brand)]),
        eq(productionItems.status, "Idea"),
        isNull(productionItems.deletedAt),
        // Same rows the queue's triage tabs hold (queue-view.tsx → ideaItems).
        sql`coalesce(${productionItems.sourceType}, '') not in ('cross_post', 'repost')`,
        sql`coalesce(${productionItems.postType}, '') <> 'youtube_long'`,
        sql`${productionItems.createdAt} < ${cutoff.toISOString()}::timestamptz`,
        sql`not ${ideaEditedSince(cutoff)}`
      )
    )
    .groupBy(productionItems.format, isClip);
  const out: OlderIdeaCounts = { total: 0, byFormat: {}, clipByFormat: {} };
  for (const r of rows) {
    const n = Number(r.n);
    out.total += n;
    if (!r.format) continue;
    out.byFormat[r.format] = (out.byFormat[r.format] ?? 0) + n;
    if (r.clip) out.clipByFormat[r.format] = (out.clipByFormat[r.format] ?? 0) + n;
  }
  return out;
}

export async function getProductionPipeline(
  brand: string,
  options?: {
    excludeIdea?: boolean;
    /** Leave out Idea rows the queue's "Last 30 days" view can't show
     *  (created and first edited before this instant). Non-Idea rows stay. */
    ideasSince?: Date;
  }
): Promise<ProductionItem[]> {
  const editors = aliasedTable(users, "editor_user");
  const ideasSince = options?.ideasSince;

  let inFlightStatuses = await resolveInFlightStatuses(brand);
  if (options?.excludeIdea) {
    inFlightStatuses = inFlightStatuses.filter((s) => s !== "Idea");
  }

  const rows = await db
    .select({
      item: {
        id: productionItems.id,
        notionId: productionItems.notionId,
        youtubeId: productionItems.youtubeId,
        youtubeUrl: productionItems.youtubeUrl,
        thumbnail: productionItems.thumbnail,
        title: productionItems.title,
        publishedDate: productionItems.publishedDate,
        publishedAt: productionItems.publishedAt,
        status: productionItems.status,
        platform: productionItems.platform,
        postType: productionItems.postType,
        accountId: productionItems.accountId,
        format: productionItems.format,
        brand: productionItems.brand,
        campaign: productionItems.campaign,
        utmCampaign: productionItems.utmCampaign,
        publishedLink: productionItems.publishedLink,
        isExternal: productionItems.isExternal,
        views: productionItems.views,
        likes: productionItems.likes,
        comments: productionItems.comments,
        clicks: productionItems.clicks,
        leads: productionItems.leads,
        hubspotLeads: productionItems.hubspotLeads,
        ctrFirstHour: productionItems.ctrFirstHour,
        apvFirst24Hours: productionItems.apvFirst24Hours,
        editorEmail: productionItems.editorEmail,
        editorName: productionItems.editorName,
        editorUserId: productionItems.editorUserId,
        viewsEstimated: productionItems.viewsEstimated,
        viewsSource: productionItems.viewsSource,
        lastPerformanceSyncAt: productionItems.lastPerformanceSyncAt,
        sourceType: productionItems.sourceType,
        sourceClipIdeaId: productionItems.sourceClipIdeaId,
        repostedFromItemId: productionItems.repostedFromItemId,
        pillarContentItemId: productionItems.pillarContentItemId,
        posterS3Key: productionItems.posterS3Key,
        mediaS3Key: productionItems.mediaS3Key,
        mediaContentType: productionItems.mediaContentType,
        predictedViewsSnapshot: productionItems.predictedViewsSnapshot,
        predictedViewsSnapshotAt: productionItems.predictedViewsSnapshotAt,
        createdAt: productionItems.createdAt,
        updatedAt: productionItems.updatedAt,
      },
      editorUserName: editors.name,
      editorAvatarUrl: editors.avatarUrl,
      accountId: accounts.id,
      accountPlatform: accounts.platform,
      accountHandle: accounts.handle,
      accountDisplayName: accounts.displayName,
      accountAvatarUrl: accounts.avatarUrl,
      accountBrandSlug: brands.slug,
      accountBrandLabel: brands.label,
      // LLM per-clip estimate (rows promoted from a clip-idea only — i.e.
      // sourceClipIdeaId IS NOT NULL). The partial unique index on
      // source_clip_idea_id keeps the join 1:1 without exploding row
      // counts for non-clip items.
      clipEstimatedViews: clipIdeas.estimatedViews,
      // Algorithm version that generated this clip idea (V5, V6 = "Splice v6", etc.).
      clipPromptVersion: clipIdeas.promptVersion,
    })
    .from(productionItems)
    .leftJoin(editors, eq(editors.id, productionItems.editorUserId))
    .leftJoin(accounts, eq(accounts.id, productionItems.accountId))
    .leftJoin(brands, eq(brands.id, accounts.brandId))
    .leftJoin(clipIdeas, eq(clipIdeas.id, productionItems.sourceClipIdeaId))
    .where(
      and(
        // `brand="all"` is the cross-brand sentinel; drop the predicate
        // entirely so /all/queue and /all/production aggregate everything.
        ...(brand === "all" ? [] : [eq(productionItems.brand, brand)]),
        inArray(productionItems.status, inFlightStatuses),
        isNull(productionItems.deletedAt),
        ...(ideasSince
          ? [
              or(
                sql`${productionItems.status} <> 'Idea'`,
                gte(productionItems.createdAt, ideasSince),
                ideaEditedSince(ideasSince)
              ),
            ]
          : [])
      )
    );

  // Resolve pillar titles for any clip / repurpose row whose pillar lives
  // in the same productionItems table. Done as a separate IN query rather
  // than a self-join because Drizzle's type inference chokes on aliased
  // self-joins and the cardinality is small (one extra round-trip, ~one
  // row per distinct pillar — typically <50 in a brand's queue).
  const pillarIds = Array.from(
    new Set(
      rows
        .map((r) => r.item.pillarContentItemId)
        .filter((id): id is string => !!id)
    )
  );
  const pillarTitleById = new Map<string, string | null>();
  const pillarPublishedDateById = new Map<string, string | null>();
  if (pillarIds.length > 0) {
    const pillarRows = await db
      .select({
        id: productionItems.id,
        title: productionItems.title,
        publishedDate: productionItems.publishedDate,
      })
      .from(productionItems)
      .where(inArray(productionItems.id, pillarIds));
    for (const p of pillarRows) {
      pillarTitleById.set(p.id, p.title ?? null);
      pillarPublishedDateById.set(p.id, p.publishedDate ?? null);
    }
  }

  // For each item, find when the first real edit happened (first
  // content_changed event). Auto-generated items (clip-idea pipeline) have a
  // created_at that reflects the automation run, not when an editor picked
  // them up — using the first edit timestamp shows something meaningful.
  const itemIds = rows.map((r) => r.item.id);
  const firstEditById = new Map<string, Date>();
  if (itemIds.length > 0) {
    const firstEditRows = await db
      .select({
        contentItemId: contentEvents.contentItemId,
        firstEditAt: min(contentEvents.createdAt),
      })
      .from(contentEvents)
      .where(
        and(
          inArray(contentEvents.contentItemId, itemIds),
          eq(contentEvents.eventType, "content_changed")
        )
      )
      .groupBy(contentEvents.contentItemId);
    for (const row of firstEditRows) {
      if (row.firstEditAt) firstEditById.set(row.contentItemId, row.firstEditAt);
    }
  }

  // When each item entered its current status: the latest status_change
  // whose `to` is that status. Items born in their status (cross-posts start
  // Ready To Publish) have none and fall back to created_at in the mapper.
  const statusSinceById = new Map<string, Date>();
  if (itemIds.length > 0) {
    const statusRows = await db
      .select({
        contentItemId: contentEvents.contentItemId,
        to: sql<string | null>`${contentEvents.payload}->>'to'`,
        at: sql<Date | string>`max(${contentEvents.createdAt})`,
      })
      .from(contentEvents)
      .where(
        and(
          inArray(contentEvents.contentItemId, itemIds),
          eq(contentEvents.eventType, "status_change")
        )
      )
      .groupBy(contentEvents.contentItemId, sql`${contentEvents.payload}->>'to'`);
    const statusById = new Map(rows.map((r) => [r.item.id, r.item.status]));
    for (const row of statusRows) {
      if (!row.at || row.to !== statusById.get(row.contentItemId)) continue;
      statusSinceById.set(row.contentItemId, new Date(row.at));
    }
  }

  // Open comments from the last RECENT_COMMENT_HOURS, newest first, so the
  // list can say "💬 2" on posts with fresh feedback. Who wrote them is kept
  // (not a count) because the report is cached and shared: the row drops the
  // viewer's own at render time (lib/production/new-comments).
  const recentCommentsById = new Map<string, RecentComment[]>();
  if (itemIds.length > 0) {
    const commentRows = await db
      .select({
        contentItemId: contentComments.contentItemId,
        at: contentComments.createdAt,
        byUserId: contentComments.userId,
        userName: users.name,
        authorName: contentComments.authorName,
      })
      .from(contentComments)
      .leftJoin(users, eq(users.id, contentComments.userId))
      .where(
        and(
          inArray(contentComments.contentItemId, itemIds),
          isNull(contentComments.resolvedAt),
          gte(
            contentComments.createdAt,
            sql`now() - make_interval(hours => ${RECENT_COMMENT_HOURS})`
          )
        )
      )
      .orderBy(sql`${contentComments.createdAt} desc`);
    for (const c of commentRows) {
      const list = recentCommentsById.get(c.contentItemId) ?? [];
      const name = c.userName ?? c.authorName;
      list.push({
        at: new Date(c.at).toISOString(),
        byUserId: c.byUserId,
        by: name ? name.trim().split(/\s+/)[0] : null,
      });
      recentCommentsById.set(c.contentItemId, list);
    }
  }

  // Review rows: the link the editor handed the work back with (the upload in
  // YouTube Studio, the Canva design) — lib/production/delivery-link.
  const deliveryLinkById = await loadDeliveryLinks(
    rows
      .filter((r) => r.item.status === REVIEW)
      .map((r) => ({ id: r.item.id, statusSince: statusSinceById.get(r.item.id) ?? r.item.createdAt })),
  );

  return rows.map((r) =>
    mapProductionItem(r.item, {
      statusSince: statusSinceById.get(r.item.id) ?? null,
      recentComments: recentCommentsById.get(r.item.id) ?? [],
      deliveryLink: deliveryLinkById.get(r.item.id) ?? null,
      editorUserName: r.editorUserName,
      editorAvatarUrl: r.editorAvatarUrl,
      account: r.accountId
        ? {
            id: r.accountId,
            platform: r.accountPlatform!,
            handle: r.accountHandle!,
            displayName: r.accountDisplayName,
            avatarUrl: r.accountAvatarUrl ?? null,
            brandSlug: r.accountBrandSlug!,
            brandLabel: r.accountBrandLabel!,
          }
        : null,
      clipEstimatedViews:
        r.clipEstimatedViews != null ? Number(r.clipEstimatedViews) : null,
      clipAlgorithmLabel:
        r.clipPromptVersion != null
          ? algorithmLabel(r.clipPromptVersion)
          : null,
      pillarContentTitle: r.item.pillarContentItemId
        ? pillarTitleById.get(r.item.pillarContentItemId) ?? null
        : null,
      pillarPublishedDate: r.item.pillarContentItemId
        ? pillarPublishedDateById.get(r.item.pillarContentItemId) ?? null
        : null,
      firstEditAt: firstEditById.get(r.item.id) ?? null,
    })
  );
}

const SHORT_FORM_PLATFORMS = ["YouTube Shorts", "Instagram Reel", "TikTok"];

export interface TopShortFormRow {
  id: string;
  title: string | null;
  platform: string[] | null;
  format: string | null;
  views: number | null;
  publishedDate: string | null;
  pillarContentItemId: string | null;
  hook: string | null;
}

export interface TopShortFormRowRich extends TopShortFormRow {
  /** On-video burn-in narrator line (the bold overlay above the speaker).
   *  Distinct from `hook` so we can show both signals to the clip-idea agent
   *  even when one is missing. Currently sparse — backfill is a separate pass. */
  overlay: string | null;
  contentBody: string | null;
  coverDescription: string | null;
  likes: number | null;
  comments: number | null;
  /** First ~1200 chars of the reel's own transcript (when one exists). */
  openingTranscript: string | null;
}

export interface TopShortFormPerformers {
  /** Rich-shaped top performers in the brand's preferred clip format. The
   *  clip-idea agent treats these as the pattern-match ground truth — full
   *  hook + caption + opening transcript + engagement. */
  blueprint: TopShortFormRowRich[];
  /** Lighter, broader short-form winners (any format) for view-count
   *  calibration. Excludes any id that's already in `blueprint`. */
  bench: TopShortFormRow[];
}

/**
 * Top-performing clips for a brand in (or related to) a specific format.
 * Used by the clip-idea agent as ground-truth examples of what works for
 * this audience. Originally short-form-only; generalized 2026-05-21 to
 * support non-short-form clip formats (e.g. X Quotables) — the
 * `restrictPlatforms` param controls the platform filter at runtime.
 *
 * Returns a tiered shape (since 2026-05-01 / prompt V5):
 *   - `blueprint`: top N where format = `preferredFormat` AND the row has
 *     a non-null hook. SELECT pulls caption, cover description, engagement,
 *     and the first ~1200 chars of the post's own transcript via a left
 *     join on `transcripts`.
 *   - `bench`: top N matching the `restrictPlatforms` filter regardless of
 *     format, excluding anything already in `blueprint` (by id). Same
 *     shape as `TopShortFormRow`.
 *
 * Optionally excludes direct children of a given pillar so the brand-wide
 * sample doesn't overlap with the pillar's own derivatives block.
 */
export async function topShortFormPerformers(params: {
  brand: string;
  excludeDerivativesOfPillarId?: string;
  preferredFormat?: string;
  blueprintLimit?: number;
  benchLimit?: number;
  /** Restrict blueprint + bench to rows whose `platform` JSONB contains
   *  ANY of these labels. Pass e.g. `["Instagram Reel", "TikTok",
   *  "YouTube Shorts"]` for short-form Reels-style formats, `["X"]` for
   *  X Quotables. Defaults to the legacy short-form set when omitted so
   *  Repackage Section w/ Hook keeps its existing behavior. Pass an
   *  empty array to disable the platform filter entirely. */
  restrictPlatforms?: string[];
}): Promise<TopShortFormPerformers> {
  const {
    brand,
    excludeDerivativesOfPillarId,
    preferredFormat,
    blueprintLimit = 10,
    benchLimit = 20,
    restrictPlatforms,
  } = params;

  const platformFilter =
    restrictPlatforms === undefined
      ? SHORT_FORM_PLATFORMS
      : restrictPlatforms;

  const baseConditions = [
    eq(productionItems.brand, brand),
    eq(productionItems.status, "Published"),
    isNotNull(productionItems.views),
    isNull(productionItems.deletedAt),
  ];

  if (platformFilter.length > 0) {
    // JSONB containment — "any of these platforms" via OR over containment
    // for each label. Mirrors the pattern at queries.ts:116-120.
    const platformOr = sql.join(
      platformFilter.map(
        (p) =>
          sql`${productionItems.platform}::jsonb @> ${JSON.stringify([p])}::jsonb`
      ),
      sql` OR `
    );
    baseConditions.push(sql`(${platformOr})`);
  }

  if (excludeDerivativesOfPillarId) {
    // Exclude direct children of the pillar. Grandchildren etc. stay — for the
    // small sample the overlap cost is tiny and a recursive exclude is overkill.
    baseConditions.push(
      sql`(${productionItems.pillarContentItemId} IS NULL OR ${productionItems.pillarContentItemId} <> ${excludeDerivativesOfPillarId})`
    );
  }

  // Blueprint: format-locked top performers with the rich payload joined.
  // Only run when a preferredFormat is set — otherwise blueprint is empty
  // and the agent falls back to bench-only context.
  const blueprintRows: TopShortFormRowRich[] = preferredFormat
    ? (
        await db
          .select({
            id: productionItems.id,
            title: productionItems.title,
            platform: productionItems.platform,
            format: productionItems.format,
            views: productionItems.views,
            publishedDate: productionItems.publishedDate,
            pillarContentItemId: productionItems.pillarContentItemId,
            hook: productionItems.hook,
            overlay: productionItems.overlay,
            contentBody: productionItems.contentBody,
            coverDescription: productionItems.coverDescription,
            likes: productionItems.likes,
            comments: productionItems.comments,
            openingTranscript: sql<string | null>`LEFT(${transcripts.fullText}, 1200)`,
          })
          .from(productionItems)
          .leftJoin(
            transcripts,
            eq(transcripts.productionItemId, productionItems.id)
          )
          .where(
            and(
              ...baseConditions,
              eq(productionItems.format, preferredFormat),
              isNotNull(productionItems.hook),
              sql`${productionItems.hook} <> ''`
            )
          )
          .orderBy(sql`${productionItems.views} DESC NULLS LAST`)
          .limit(blueprintLimit)
      ).map((r) => ({
        ...r,
        platform: r.platform as string[] | null,
      }))
    : [];

  // Bench: broader top performers, light shape, excluding ids already in
  // blueprint to avoid duplication.
  const benchExcludeIds = blueprintRows.map((r) => r.id);
  const benchRows = await db
    .select({
      id: productionItems.id,
      title: productionItems.title,
      platform: productionItems.platform,
      format: productionItems.format,
      views: productionItems.views,
      publishedDate: productionItems.publishedDate,
      pillarContentItemId: productionItems.pillarContentItemId,
      hook: productionItems.hook,
    })
    .from(productionItems)
    .where(
      and(
        ...baseConditions,
        ...(benchExcludeIds.length > 0
          ? [sql`${productionItems.id} NOT IN (${sql.join(benchExcludeIds.map((id) => sql`${id}`), sql`, `)})`]
          : [])
      )
    )
    .orderBy(sql`${productionItems.views} DESC NULLS LAST`)
    .limit(benchLimit);

  return {
    blueprint: blueprintRows,
    bench: benchRows.map((r) => ({
      ...r,
      platform: r.platform as string[] | null,
    })),
  };
}

/* ------------------------------------------------------------------ */
/*  Coverage map                                                       */
/* ------------------------------------------------------------------ */

export interface CoverageRow {
  brand: string;
  platform: string;
  total: number;
  hasTranscript: number;
  hasEnrichment: number;
  hasPerfSync: number;
  hasMedia: number;
  hasAuthor: number;
  hasHook: number;
  hasClipIdeas: number;
  hasEvergreen: number;
}

/**
 * One row per (brand, primary platform) counting how many published items
 * have each durable data signal. Used by the `/coverage` page to spot data
 * gaps before running a backfill. "Primary platform" = first element of the
 * jsonb `platform` array; cross-posts still count once per row.
 */
export async function getCoverageMap(): Promise<CoverageRow[]> {
  const rows = (await db.execute(sql`
    SELECT
      pi.brand AS brand,
      COALESCE(pi.platform->>0, 'Unknown') AS platform,
      COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE t.id IS NOT NULL)::int AS has_transcript,
      COUNT(*) FILTER (WHERE pi.enrichment_completed_at IS NOT NULL)::int AS has_enrichment,
      COUNT(*) FILTER (WHERE pi.last_performance_sync_at IS NOT NULL)::int AS has_perf_sync,
      COUNT(*) FILTER (WHERE pi.media_s3_key IS NOT NULL)::int AS has_media,
      COUNT(*) FILTER (WHERE pi.author_handle IS NOT NULL)::int AS has_author,
      COUNT(*) FILTER (WHERE pi.hook IS NOT NULL)::int AS has_hook,
      COUNT(*) FILTER (WHERE ci_exists.one IS NOT NULL)::int AS has_clip_ideas,
      COUNT(*) FILTER (WHERE pi.evergreen_evaluated_at IS NOT NULL)::int AS has_evergreen
    FROM production_items pi
    LEFT JOIN transcripts t ON t.production_item_id = pi.id
    LEFT JOIN LATERAL (
      SELECT 1 AS one FROM clip_ideas
      WHERE source_production_item_id = pi.id
      LIMIT 1
    ) ci_exists ON TRUE
    WHERE pi.status = 'Published'
    GROUP BY pi.brand, platform
    ORDER BY pi.brand ASC, total DESC
  `)) as unknown as Array<{
    brand: string;
    platform: string;
    total: number;
    has_transcript: number;
    has_enrichment: number;
    has_perf_sync: number;
    has_media: number;
    has_author: number;
    has_hook: number;
    has_clip_ideas: number;
    has_evergreen: number;
  }>;

  return rows.map((r) => ({
    brand: r.brand,
    platform: r.platform,
    total: Number(r.total),
    hasTranscript: Number(r.has_transcript),
    hasEnrichment: Number(r.has_enrichment),
    hasPerfSync: Number(r.has_perf_sync),
    hasMedia: Number(r.has_media),
    hasAuthor: Number(r.has_author),
    hasHook: Number(r.has_hook),
    hasClipIdeas: Number(r.has_clip_ideas),
    hasEvergreen: Number(r.has_evergreen),
  }));
}

export interface HookSourceBreakdown {
  brand: string;
  total: number;
  withHook: number;
  withCoverDescription: number;
  bySource: {
    clip_idea: number;
    llm: number;
    vision: number;
    overlay: number;
    content_body: number;
    title: number;
    manual: number;
    other: number;
  };
}

/**
 * Per-brand breakdown of hook-population by source. Distinct from the
 * coverage table's single "has hook" column — answers "where did the hook
 * text come from?" so we can tell whether a brand's hooks are real
 * (LLM/clip_idea) or just title-fallback.
 */
export async function getHookSourceBreakdown(): Promise<HookSourceBreakdown[]> {
  const [bySourceRows, coverRows] = await Promise.all([
    db.execute(sql`
      SELECT
        pi.brand AS brand,
        pi.hook_source AS hook_source,
        COUNT(*)::int AS n,
        COUNT(*) FILTER (WHERE pi.hook IS NOT NULL)::int AS n_with_hook
      FROM production_items pi
      WHERE pi.status = 'Published'
      GROUP BY pi.brand, pi.hook_source
      ORDER BY pi.brand ASC
    `) as unknown as Promise<
      Array<{
        brand: string;
        hook_source: string | null;
        n: number;
        n_with_hook: number;
      }>
    >,
    db.execute(sql`
      SELECT
        pi.brand AS brand,
        COUNT(*) FILTER (WHERE pi.cover_description IS NOT NULL)::int AS n_with_cover
      FROM production_items pi
      WHERE pi.status = 'Published'
      GROUP BY pi.brand
    `) as unknown as Promise<
      Array<{ brand: string; n_with_cover: number }>
    >,
  ]);

  const coverByBrand = new Map(
    coverRows.map((r) => [r.brand, Number(r.n_with_cover)])
  );

  const byBrand = new Map<string, HookSourceBreakdown>();
  for (const r of bySourceRows) {
    let entry = byBrand.get(r.brand);
    if (!entry) {
      entry = {
        brand: r.brand,
        total: 0,
        withHook: 0,
        withCoverDescription: coverByBrand.get(r.brand) ?? 0,
        bySource: {
          clip_idea: 0,
          llm: 0,
          vision: 0,
          overlay: 0,
          content_body: 0,
          title: 0,
          manual: 0,
          other: 0,
        },
      };
      byBrand.set(r.brand, entry);
    }
    const n = Number(r.n);
    const nWithHook = Number(r.n_with_hook);
    entry.total += n;
    entry.withHook += nWithHook;

    if (nWithHook === 0) continue;
    switch (r.hook_source) {
      case "clip_idea":
      case "llm":
      case "vision":
      case "overlay":
      case "content_body":
      case "title":
      case "manual":
        entry.bySource[r.hook_source] += nWithHook;
        break;
      default:
        entry.bySource.other += nWithHook;
    }
  }
  return Array.from(byBrand.values()).sort((a, b) =>
    a.brand.localeCompare(b.brand)
  );
}

// ─── Velocity snapshot coverage ────────────────────────────────────────

export interface VelocityCoverageCell {
  /** Items eligible for this checkpoint: Published originals with a
   *  non-null `publishedAt` older than the checkpoint's windowMax (so the
   *  window has had its chance) AND published within the last 14 days
   *  (so we measure recent tracking health, not ancient history). */
  expected: number;
  /** How many of those items have a `view_snapshots` row for this
   *  checkpoint. */
  captured: number;
}

export interface VelocityCoverageRow {
  brand: string;
  /** Keyed by `VelocityCheckpointKey` — "15m" | "30m" | "1h" | ... */
  checkpoints: Record<string, VelocityCoverageCell>;
}

/**
 * Per-brand velocity-snapshot capture rate.
 *
 * For each of the 8 checkpoints, counts:
 *   - `expected` = Published originals with a publishedAt >= now-14d AND
 *      <= now - windowMax. (Eligible: published recently enough that the
 *      system was live, and long enough ago that the window has closed
 *      and any scheduled job should have fired by now.)
 *   - `captured` = how many of those have a `view_snapshots` row for
 *      this checkpoint_key.
 *
 * `captured / expected` → the health metric the /coverage page shows.
 * 100% is unrealistic — LinkedIn and YouTube Community posts legitimately
 * return no view signal until some likes accrue, so their snapshots are
 * correctly skipped (not a bug). Expect ≥80% on healthy weeks.
 */
export async function getVelocityCoverage(): Promise<VelocityCoverageRow[]> {
  const rows = await db.execute<{
    brand: string;
    checkpoint_key: string;
    expected: string;
    captured: string;
  }>(sql`
    WITH checkpoints AS (
      SELECT * FROM (VALUES
        ('15m', 22),
        ('30m', 45),
        ('1h', 90),
        ('2h', 179),
        ('4h', 300),
        ('8h', 720),
        ('24h', 2160),
        ('48h', 4320)
      ) AS t(key, window_max_min)
    ),
    -- Use the earliest taken_at as the velocity-tracking-live-since
    -- epoch. Items published before this point never had a chance to be
    -- captured and would unfairly drag the denominator to 0%. If no
    -- snapshots exist yet, COALESCE falls back to a far-future date so
    -- the expected count is 0 and the UI section hides.
    tracking_since AS (
      SELECT COALESCE(
        (SELECT min(taken_at) FROM view_snapshots),
        '9999-12-31'::timestamptz
      ) AS ts
    ),
    eligible AS (
      SELECT
        pi.id,
        pi.brand,
        cp.key AS checkpoint_key
      FROM production_items pi
      CROSS JOIN checkpoints cp
      CROSS JOIN tracking_since t
      WHERE pi.status = 'Published'
        AND pi.source_type = 'original'
        AND pi.deleted_at IS NULL
        AND pi.published_at IS NOT NULL
        AND pi.published_at <= now() - (cp.window_max_min * interval '1 minute')
        AND pi.published_at >= now() - interval '14 days'
        -- Only count items published after the capture system was running.
        AND pi.published_at >= t.ts
    )
    SELECT
      e.brand,
      e.checkpoint_key,
      count(*)::text AS expected,
      count(vs.id)::text AS captured
    FROM eligible e
    LEFT JOIN view_snapshots vs
      ON vs.production_item_id = e.id
     AND vs.checkpoint_key = e.checkpoint_key
    GROUP BY e.brand, e.checkpoint_key
  `);

  const byBrand = new Map<string, VelocityCoverageRow>();
  for (const r of rows) {
    let entry = byBrand.get(r.brand);
    if (!entry) {
      entry = { brand: r.brand, checkpoints: {} };
      byBrand.set(r.brand, entry);
    }
    entry.checkpoints[r.checkpoint_key] = {
      expected: Number(r.expected),
      captured: Number(r.captured),
    };
  }
  return Array.from(byBrand.values()).sort((a, b) =>
    a.brand.localeCompare(b.brand)
  );
}

// ---------------------------------------------------------------------------
// Top Bangers
// ---------------------------------------------------------------------------

export interface TopBangersParams {
  brand: string;
  platform?: string;
  startDate?: string;
  endDate?: string;
  limit?: number;
}

export interface BangerItem {
  rank: number;
  id: string;
  title: string | null;
  thumbnail: string | null;
  posterUrl: string | null;
  mediaUrl: string | null;
  mediaContentType: string | null;
  format: string | null;
  postType: string | null;
  platform: string | null;
  accountHandle: string | null;
  accountAvatarUrl: string | null;
  publishedAt: string | null;
  views: number;
  vsAvg: number;
  badge: "viral" | "trending" | "outlier" | null;
  sourceType: string | null;
}

export interface TopBangersResult {
  items: BangerItem[];
  stats: {
    totalViews: number;
    avgViewsPerBanger: number;
    bestChannel: string | null;
    bestFormat: string | null;
  };
}

export async function getTopBangers(
  params: TopBangersParams
): Promise<TopBangersResult> {
  const { brand, platform = "all", startDate, endDate, limit = 10 } = params;

  const conditions = [
    isNotNull(productionItems.views),
    isNotNull(productionItems.publishedAt),
    isNull(productionItems.deletedAt),
  ];

  if (brand !== "all") {
    conditions.push(eq(productionItems.brand, brand));
  }

  if (startDate) {
    conditions.push(gte(productionItems.publishedAt, new Date(startDate)));
  }
  if (endDate) {
    conditions.push(lte(productionItems.publishedAt, new Date(endDate)));
  }

  if (platform !== "all") {
    conditions.push(eq(accounts.platform, platform));
  }

  // 1. Fetch per-postType averages for classification
  const avgRows = await db
    .select({
      postType: productionItems.postType,
      avgViews: sql<number>`avg(${productionItems.views})`.as("avg_views"),
    })
    .from(productionItems)
    .leftJoin(accounts, eq(productionItems.accountId, accounts.id))
    .where(and(...conditions))
    .groupBy(productionItems.postType);

  const avgByPostType = new Map<string | null, number>();
  for (const row of avgRows) {
    avgByPostType.set(row.postType, Number(row.avgViews) || 1);
  }

  // 2. Fetch top N items
  const topItems = await db
    .select({
      id: productionItems.id,
      title: productionItems.title,
      thumbnail: productionItems.thumbnail,
      format: productionItems.format,
      postType: productionItems.postType,
      publishedAt: productionItems.publishedAt,
      views: productionItems.views,
      accountPlatform: accounts.platform,
      accountHandle: accounts.handle,
      accountAvatarUrl: accounts.avatarUrl,
      posterS3Key: productionItems.posterS3Key,
      mediaS3Key: productionItems.mediaS3Key,
      mediaContentType: productionItems.mediaContentType,
      sourceType: productionItems.sourceType,
    })
    .from(productionItems)
    .leftJoin(accounts, eq(productionItems.accountId, accounts.id))
    .where(and(...conditions))
    .orderBy(sql`${productionItems.views} desc nulls last`)
    .limit(limit);

  // 3. Classify and build result
  const items: BangerItem[] = topItems.map((row, i) => {
    const avg = avgByPostType.get(row.postType) ?? 1;
    const vsAvg = row.views ? Math.round((row.views / avg) * 10) / 10 : 0;
    let badge: BangerItem["badge"] = null;
    if (vsAvg >= 3) badge = "viral";
    else if (vsAvg >= 2) badge = "trending";
    else if (vsAvg >= 1.2) badge = "outlier";

    return {
      rank: i + 1,
      id: row.id,
      title: row.title,
      thumbnail: row.thumbnail,
      posterUrl: null as string | null,
      mediaUrl: null as string | null,
      mediaContentType: row.mediaContentType ?? null,
      format: row.format,
      postType: row.postType,
      platform: row.accountPlatform,
      accountHandle: row.accountHandle,
      accountAvatarUrl: row.accountAvatarUrl,
      publishedAt: row.publishedAt?.toISOString() ?? null,
      views: row.views ?? 0,
      vsAvg,
      badge,
      sourceType: row.sourceType ?? null,
    };
  });

  // Presign S3 cover URLs
  const s3Keys = new Set<string>();
  for (const row of topItems) {
    if (row.posterS3Key) s3Keys.add(row.posterS3Key);
    if (row.mediaS3Key) s3Keys.add(row.mediaS3Key);
  }
  const urlByKey = new Map<string, string>();
  await Promise.all(
    [...s3Keys].map(async (key) => {
      urlByKey.set(key, await getPresignedGetUrl(key, 60 * 60));
    })
  );
  for (let i = 0; i < items.length; i++) {
    const row = topItems[i];
    items[i].posterUrl = row.posterS3Key ? urlByKey.get(row.posterS3Key) ?? null : null;
    items[i].mediaUrl = row.mediaS3Key ? urlByKey.get(row.mediaS3Key) ?? null : null;
  }

  // 4. Summary stats
  const totalViews = items.reduce((sum, it) => sum + it.views, 0);
  const avgViewsPerBanger =
    items.length > 0 ? Math.round(totalViews / items.length) : 0;

  const channelCounts = new Map<string, number>();
  for (const it of items) {
    if (it.platform) {
      channelCounts.set(it.platform, (channelCounts.get(it.platform) ?? 0) + 1);
    }
  }
  let bestChannel: string | null = null;
  let bestChannelCount = 0;
  for (const [ch, count] of channelCounts) {
    if (count > bestChannelCount) {
      bestChannel = ch;
      bestChannelCount = count;
    }
  }

  const formatCounts = new Map<string, number>();
  for (const it of items) {
    if (it.format) {
      formatCounts.set(it.format, (formatCounts.get(it.format) ?? 0) + 1);
    }
  }
  let bestFormat: string | null = null;
  let bestFormatCount = 0;
  for (const [f, count] of formatCounts) {
    if (count > bestFormatCount) {
      bestFormat = f;
      bestFormatCount = count;
    }
  }

  return {
    items,
    stats: {
      totalViews,
      avgViewsPerBanger,
      bestChannel,
      bestFormat,
    },
  };
}
