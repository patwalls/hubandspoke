// Real per-post metrics from Sprout Social onto production_items.
//
// Why: SC only sees public counts. On LinkedIn / Facebook / IG feed / Threads
// there's no public view number, so those rows carry a likes-multiplier guess
// (view-estimator.ts) that can be off by 10×+. Sprout has the owner-side
// impressions for every profile connected in HubSpot's Sprout org.
//
// Two steps, both run by the `sprout-metrics-sync` task (every 6h, dark until
// SPROUT_METRICS_ENABLED):
//   1. linkSproutProfiles — stamp accounts.sprout_customer_profile_id by
//      handle / native id, falling back to "whose posts are these?" overlap.
//   2. syncSproutMetrics — pull lifetime analytics for the linked profiles'
//      posts in the window and write them on the matching items.
//
// Ownership rule (see views-source.ts): Sprout writes `views` (+ likes and
// comments) only on post types the estimator would otherwise guess at, and
// stamps views_source='sprout' so the SC estimate paths leave them alone.
// On reels / TikTok / YouTube SC's public counts are real and fresher, so
// Sprout only adds reach + shares there. See docs/automation.md →
// sprout-metrics-sync.

import { and, eq, inArray, isNotNull, isNull, or } from "drizzle-orm";
import { db } from "@/lib/db";
import { accounts, productionItems, syncLogs } from "@/lib/db/schema";
import { extractContentId } from "@/lib/platform-url";
import { shouldEstimate } from "./view-estimator";
import { SPROUT_VIEWS_SOURCE } from "./views-source";
import {
  SPROUT_MAX_PROFILES_PER_REQUEST,
  fetchSproutPostAnalytics,
  listSproutProfiles,
  type SproutPost,
  type SproutProfile,
} from "./sprout-client";

export type FetchSproutPosts = (profileIds: string[], since: Date, until: Date) => Promise<SproutPost[]>;
export type ListSproutProfiles = () => Promise<SproutProfile[]>;

/**
 * Sprout rejects a whole analytics request with 403 "Unauthorized customer
 * profile IDs in request: [a, b]" when any one profile in it is no longer
 * covered by the token (prod 2026-12-10: two profiles took down every run).
 * Drop the named ids, note them in `skipped`, and retry the rest once.
 */
export async function fetchSkippingUnauthorized(fetchPosts: FetchSproutPosts, ids: string[], since: Date, until: Date, skipped: Set<string>): Promise<SproutPost[]> {
  try {
    return await fetchPosts(ids, since, until);
  } catch (err) {
    const named = err instanceof Error && /\b403\b/.test(err.message) ? err.message.match(/Unauthorized customer profile IDs in request: \[([^\]]*)\]/) : null;
    const bad = new Set((named?.[1] ?? "").split(",").map((x) => x.trim()).filter(Boolean));
    const rest = ids.filter((id) => !bad.has(id));
    if (bad.size === 0 || rest.length === ids.length) throw err;
    for (const id of ids) if (bad.has(id)) skipped.add(id);
    return rest.length > 0 ? fetchPosts(rest, since, until) : [];
  }
}

/** Sprout network_type → accounts.platform. X is left out on purpose: Sprout does return X impressions
 *  (verified 2026-11-30), but they're the same public number SC already gives us, so v1 doesn't link X. */
export const SPROUT_NETWORK_TO_PLATFORM: Record<string, string> = {
  fb_instagram_account: "instagram",
  linkedin_company: "linkedin",
  facebook: "facebook",
  tiktok: "tiktok",
  youtube: "youtube",
  threads: "threads",
};

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/**
 * How to find a Sprout post's item. Most networks give us the same native id
 * H&S stores in platform_content_id. LinkedIn doesn't: Sprout returns the
 * share/ugcPost URN while H&S stores the *activity* id — different numbers.
 * Both are LinkedIn snowflakes, and an activity id's embedded timestamp is the
 * publish moment, which equals Sprout's created_time (46/51 Futurepedia posts
 * within 2s in the 2026-11 check), so LinkedIn matches on time instead.
 */
export type SproutMatchKey =
  | { kind: "content-id"; id: string }
  | { kind: "linkedin-time"; ms: number }
  | null;

export function sproutMatchKey(post: Pick<SproutPost, "guid" | "permaLink" | "createdTime">, platform: string): SproutMatchKey {
  const guid = post.guid ?? "";
  const after = (prefix: string) => (guid.startsWith(prefix) ? guid.slice(prefix.length) : null);
  switch (platform) {
    case "instagram": {
      // guid is the numeric media id; H&S keys IG on the URL shortcode.
      const id = extractContentId("instagram", post.permaLink);
      return id ? { kind: "content-id", id } : null;
    }
    case "tiktok": {
      const id = after("tktvid:") ?? extractContentId("tiktok", post.permaLink);
      return id ? { kind: "content-id", id } : null;
    }
    case "youtube": {
      const id = after("ytvid:") ?? extractContentId("youtube", post.permaLink);
      return id ? { kind: "content-id", id } : null;
    }
    case "facebook": {
      // p:<pageId>_<postId>; H&S stores the bare post id (reels included).
      const pair = after("p:");
      const id = pair?.includes("_") ? pair.split("_").pop()! : null;
      return id ? { kind: "content-id", id } : null;
    }
    case "threads": {
      const id = extractContentId("threads", post.permaLink);
      return id ? { kind: "content-id", id } : null;
    }
    case "linkedin": {
      const ms = Date.parse(post.createdTime);
      return Number.isFinite(ms) ? { kind: "linkedin-time", ms } : null;
    }
    default:
      return null;
  }
}

/** Epoch ms embedded in a LinkedIn snowflake id (top 41 bits). Null for non-numeric ids. */
export function linkedinIdTimeMs(id: string | null | undefined): number | null {
  if (!id || !/^\d{15,20}$/.test(id)) return null;
  return Number(BigInt(id) >> BigInt(22));
}

export const LINKEDIN_MATCH_WINDOW_MS = 2_000;

/** The one candidate whose activity-id time is within ±2s of `ms`; null when none or ambiguous. */
export function matchLinkedInByTime<T extends { platformContentId: string | null }>(ms: number, candidates: T[]): T | null {
  const hits = candidates.filter((c) => {
    const t = linkedinIdTimeMs(c.platformContentId);
    return t != null && Math.abs(t - ms) <= LINKEDIN_MATCH_WINDOW_MS;
  });
  return hits.length === 1 ? hits[0] : null;
}

function int(v: number | null | undefined): number | null {
  return typeof v === "number" && Number.isFinite(v) ? Math.round(v) : null;
}

export interface SproutItemPatch {
  views?: number;
  viewsEstimated?: false;
  viewsSource?: typeof SPROUT_VIEWS_SOURCE;
  likes?: number;
  comments?: number;
  reach?: number;
  shares?: number;
}

/**
 * What Sprout should write on an item of `postType`. Views (as impressions —
 * the same quantity the estimator approximates) + likes/comments only on
 * estimated post types; reach + shares everywhere.
 */
export function sproutPatchFor(postType: string | null, metrics: SproutPost["metrics"]): SproutItemPatch {
  const patch: SproutItemPatch = {};
  const reach = int(metrics["lifetime.impressions_unique"]);
  const shares = int(metrics["lifetime.shares_count"]);
  if (reach != null) patch.reach = reach;
  if (shares != null) patch.shares = shares;
  if (shouldEstimate(postType)) {
    const views = int(metrics["lifetime.impressions"]) ?? int(metrics["lifetime.video_views"]);
    if (views != null) {
      patch.views = views;
      patch.viewsEstimated = false;
      patch.viewsSource = SPROUT_VIEWS_SOURCE;
    }
    const likes = int(metrics["lifetime.likes"]);
    const comments = int(metrics["lifetime.comments_count"]);
    if (likes != null) patch.likes = likes;
    if (comments != null) patch.comments = comments;
  }
  return patch;
}

type ItemRow = {
  id: string;
  postType: string | null;
  platformContentId: string | null;
  views: number | null;
  viewsEstimated: boolean | null;
  viewsSource: string | null;
  likes: number | null;
  comments: number | null;
  reach: number | null;
  shares: number | null;
};

/** Only the fields that would actually change. Empty object = skip the write. */
export function changedFields(row: ItemRow, patch: SproutItemPatch): SproutItemPatch {
  const out: SproutItemPatch = {};
  for (const [k, v] of Object.entries(patch) as [keyof SproutItemPatch, never][]) {
    if (row[k as keyof ItemRow] !== v) out[k] = v;
  }
  return out;
}

const normHandle = (s: string | null | undefined) => (s ?? "").trim().toLowerCase().replace(/^@/, "");

// ---------------------------------------------------------------------------
// Step 1: link Sprout profiles to accounts
// ---------------------------------------------------------------------------

export interface LinkReport {
  linked: Array<{ profileId: string; network: string; sproutName: string | null; accountId: string; handle: string; via: "handle" | "native-id" | "post-overlap" }>;
  alreadyLinked: number;
  unmatched: Array<{ profileId: string; network: string; sproutName: string | null }>;
}

export async function linkSproutProfiles(opts: {
  dryRun?: boolean;
  listProfiles?: ListSproutProfiles;
  fetchPosts?: FetchSproutPosts;
  now?: Date;
} = {}): Promise<LinkReport> {
  const listProfiles = opts.listProfiles ?? listSproutProfiles;
  const fetchPosts = opts.fetchPosts ?? fetchSproutPostAnalytics;
  const now = opts.now ?? new Date();

  const profiles = (await listProfiles()).filter((p) => SPROUT_NETWORK_TO_PLATFORM[p.networkType]);
  const accts = await db
    .select({
      id: accounts.id,
      platform: accounts.platform,
      handle: accounts.handle,
      externalId: accounts.externalId,
      sproutCustomerProfileId: accounts.sproutCustomerProfileId,
    })
    .from(accounts);

  const report: LinkReport = { linked: [], alreadyLinked: 0, unmatched: [] };
  const taken = new Set(accts.filter((a) => a.sproutCustomerProfileId).map((a) => a.sproutCustomerProfileId!));
  const claimedAccounts = new Set(accts.filter((a) => a.sproutCustomerProfileId).map((a) => a.id));
  const pending: SproutProfile[] = [];

  const link = async (p: SproutProfile, a: (typeof accts)[number], via: LinkReport["linked"][number]["via"]) => {
    claimedAccounts.add(a.id);
    report.linked.push({ profileId: p.customerProfileId, network: p.networkType, sproutName: p.nativeName, accountId: a.id, handle: a.handle, via });
    if (!opts.dryRun) {
      await db.update(accounts).set({ sproutCustomerProfileId: p.customerProfileId, updatedAt: new Date() }).where(eq(accounts.id, a.id));
    }
  };

  for (const p of profiles) {
    if (taken.has(p.customerProfileId)) {
      report.alreadyLinked++;
      continue;
    }
    const platform = SPROUT_NETWORK_TO_PLATFORM[p.networkType];
    const open = accts.filter((a) => a.platform === platform && !claimedAccounts.has(a.id));
    const byHandle = open.find((a) => normHandle(a.handle) === normHandle(p.nativeName));
    const byNative = !byHandle && p.nativeId ? open.find((a) => a.externalId === p.nativeId) : undefined;
    if (byHandle) await link(p, byHandle, "handle");
    else if (byNative) await link(p, byNative, "native-id");
    else pending.push(p);
  }

  // Fallback: YouTube's Sprout name is the channel's display name, and some
  // handles differ (e.g. renamed pages). Pull a month of the leftover
  // profiles' posts in one call and see which H&S account owns them.
  if (pending.length > 0) {
    const skipped = new Set<string>();
    const since = new Date(now.getTime() - 30 * 86_400_000);
    const posts: SproutPost[] = [];
    for (let i = 0; i < pending.length; i += SPROUT_MAX_PROFILES_PER_REQUEST) {
      posts.push(...(await fetchSkippingUnauthorized(fetchPosts, pending.slice(i, i + SPROUT_MAX_PROFILES_PER_REQUEST).map((p) => p.customerProfileId), since, now, skipped)));
    }
    for (const p of pending) {
      const platform = SPROUT_NETWORK_TO_PLATFORM[p.networkType];
      const ids = posts
        .filter((post) => post.customerProfileId === p.customerProfileId)
        .map((post) => sproutMatchKey(post, platform))
        .flatMap((k) => (k?.kind === "content-id" ? [k.id] : []));
      let owner: (typeof accts)[number] | undefined;
      if (ids.length > 0) {
        const rows = await db
          .selectDistinct({ accountId: productionItems.accountId })
          .from(productionItems)
          .where(and(inArray(productionItems.platformContentId, ids), isNull(productionItems.deletedAt), isNotNull(productionItems.accountId)));
        const owners = rows
          .map((r) => accts.find((a) => a.id === r.accountId))
          .filter((a): a is (typeof accts)[number] => !!a && a.platform === platform && !claimedAccounts.has(a.id));
        if (owners.length === 1 && rows.length === 1) owner = owners[0];
      }
      if (owner) await link(p, owner, "post-overlap");
      else report.unmatched.push({ profileId: p.customerProfileId, network: p.networkType, sproutName: p.nativeName });
    }
  }
  return report;
}

// ---------------------------------------------------------------------------
// Step 2: sync metrics
// ---------------------------------------------------------------------------

export interface SproutSyncResult {
  profiles: number;
  posts: number;
  matched: number;
  unmatched: number;
  updated: number;
  /** Linked profiles Sprout refused (403) this run; their accounts kept their old numbers. */
  unauthorizedProfiles: string[];
}

export async function syncSproutMetrics(opts: {
  days?: number;
  fetchPosts?: FetchSproutPosts;
  now?: Date;
} = {}): Promise<SproutSyncResult> {
  const fetchPosts = opts.fetchPosts ?? fetchSproutPostAnalytics;
  const now = opts.now ?? new Date();
  const since = new Date(now.getTime() - (opts.days ?? 180) * 86_400_000);

  const linked = await db
    .select({ id: accounts.id, platform: accounts.platform, profileId: accounts.sproutCustomerProfileId })
    .from(accounts)
    .where(isNotNull(accounts.sproutCustomerProfileId));
  const accountByProfile = new Map(linked.map((a) => [a.profileId!, a]));

  const result: SproutSyncResult = { profiles: linked.length, posts: 0, matched: 0, unmatched: 0, updated: 0, unauthorizedProfiles: [] };
  if (linked.length === 0) return result;

  const posts: SproutPost[] = [];
  const skipped = new Set<string>();
  const profileIds = [...accountByProfile.keys()];
  for (let i = 0; i < profileIds.length; i += SPROUT_MAX_PROFILES_PER_REQUEST) {
    posts.push(...(await fetchSkippingUnauthorized(fetchPosts, profileIds.slice(i, i + SPROUT_MAX_PROFILES_PER_REQUEST), since, now, skipped)));
  }
  result.unauthorizedProfiles = [...skipped];
  result.posts = posts.length;

  const accountIds = linked.map((a) => a.id);
  const items: Array<ItemRow & { accountId: string | null; publishedLink: string | null }> = await db
    .select({
      id: productionItems.id,
      accountId: productionItems.accountId,
      publishedLink: productionItems.publishedLink,
      postType: productionItems.postType,
      platformContentId: productionItems.platformContentId,
      views: productionItems.views,
      viewsEstimated: productionItems.viewsEstimated,
      viewsSource: productionItems.viewsSource,
      likes: productionItems.likes,
      comments: productionItems.comments,
      reach: productionItems.reach,
      shares: productionItems.shares,
    })
    .from(productionItems)
    .where(
      and(
        inArray(productionItems.accountId, accountIds),
        or(isNotNull(productionItems.platformContentId), isNotNull(productionItems.publishedLink)),
        isNull(productionItems.deletedAt),
      ),
    );

  // Pasted-link items (e.g. most @starter_story IG rows) never got a
  // platform_content_id; fall back to the id in their URL for matching only.
  type Candidate = { platformContentId: string | null; item: (typeof items)[number] };
  const byAccount = new Map<string, Candidate[]>();
  for (const it of items) {
    const matchId = it.platformContentId ?? extractContentId(it.postType, it.publishedLink);
    if (!matchId) continue;
    const list = byAccount.get(it.accountId!) ?? [];
    list.push({ platformContentId: matchId, item: it });
    byAccount.set(it.accountId!, list);
  }

  for (const post of posts) {
    const acct = accountByProfile.get(post.customerProfileId);
    if (!acct) continue;
    const candidates = byAccount.get(acct.id) ?? [];
    const key = sproutMatchKey(post, acct.platform);
    const item = (
      key?.kind === "content-id"
        ? candidates.find((c) => c.platformContentId === key.id)
        : key?.kind === "linkedin-time"
          ? matchLinkedInByTime(key.ms, candidates)
          : null
    )?.item;
    if (!item) {
      result.unmatched++;
      continue;
    }
    result.matched++;
    const diff = changedFields(item, sproutPatchFor(item.postType, post.metrics));
    if (Object.keys(diff).length === 0) continue;
    await db
      .update(productionItems)
      .set({
        ...diff,
        ...(diff.viewsSource || diff.views != null ? { lastPerformanceSyncAt: now, lastPerformanceSyncError: null } : {}),
        updatedAt: now,
      })
      .where(eq(productionItems.id, item.id));
    Object.assign(item, diff);
    result.updated++;
  }
  return result;
}

/** The task body: link, sync, log. */
export async function runSproutMetricsSync(): Promise<SproutSyncResult & { linkedNow: number; unlinkedProfiles: number }> {
  const startedAt = new Date();
  try {
    const link = await linkSproutProfiles();
    const sync = await syncSproutMetrics();
    await db.insert(syncLogs).values({
      syncType: "sprout-metrics",
      status: "success",
      itemsFetched: sync.posts,
      itemsUpdated: sync.updated,
      startedAt,
      completedAt: new Date(),
    });
    return { ...sync, linkedNow: link.linked.length, unlinkedProfiles: link.unmatched.length };
  } catch (err) {
    await db.insert(syncLogs).values({
      syncType: "sprout-metrics",
      status: "error",
      errorMessage: err instanceof Error ? err.message.slice(0, 1000) : String(err),
      startedAt,
      completedAt: new Date(),
    });
    throw err;
  }
}
