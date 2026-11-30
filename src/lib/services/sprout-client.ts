/**
 * HTTP client for the Sprout Social public API (api.sproutsocial.com/v1).
 * Read-only: profile metadata + owner-side post analytics for the profiles
 * connected in HubSpot's Sprout org. Used by sprout-metrics-sync.ts — nothing
 * else should call it.
 *
 * Auth: `SPROUT_SOCIAL_API_KEY` (bearer). Customer: `SPROUT_CUSTOMER_ID`
 * (defaults to HubSpot All Accounts, 1647908). Limits per Sprout: ~60 req/min
 * and 250k/month, so calls are paced ≥1.1s apart.
 *
 * DARK until `SPROUT_METRICS_ENABLED=1` (see `sproutMetricsEnabled`).
 */

const SPROUT_BASE = "https://api.sproutsocial.com/v1";
const SPROUT_TIMEOUT_MS = 30_000;
const MIN_GAP_MS = 1_100;
const PAGE_SIZE = 100;
/** Sprout caps how many profiles one analytics request may filter on. */
export const SPROUT_MAX_PROFILES_PER_REQUEST = 100;

export function sproutMetricsEnabled(): boolean {
  const v = (process.env.SPROUT_METRICS_ENABLED || "").toLowerCase();
  return (v === "1" || v === "true") && !!process.env.SPROUT_SOCIAL_API_KEY;
}

function customerId(): string {
  return process.env.SPROUT_CUSTOMER_ID || "1647908";
}

export interface SproutProfile {
  customerProfileId: string;
  /** e.g. fb_instagram_account, linkedin_company, facebook, tiktok, youtube, twitter, threads */
  networkType: string;
  name: string | null;
  nativeName: string | null;
  nativeId: string | null;
}

export interface SproutPost {
  customerProfileId: string;
  /** Network-prefixed id: igmed:…, tktvid:…, ytvid:…, p:<page>_<post>, lu:urn:li:share:… */
  guid: string;
  permaLink: string | null;
  postType: string | null;
  createdTime: string;
  metrics: Record<string, number | null | undefined>;
}

export class SproutError extends Error {
  constructor(message: string, public readonly status: number) {
    super(message);
    this.name = "SproutError";
  }
}

let lastCallAt = 0;
async function pace(): Promise<void> {
  const wait = lastCallAt + MIN_GAP_MS - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastCallAt = Date.now();
}

async function sproutRequest<T>(path: string, init: { method: "GET" | "POST"; body?: unknown }): Promise<T> {
  const key = process.env.SPROUT_SOCIAL_API_KEY;
  if (!key) throw new SproutError("SPROUT_SOCIAL_API_KEY not set", 0);
  for (let attempt = 0; ; attempt++) {
    await pace();
    const res = await fetch(`${SPROUT_BASE}${path}`, {
      method: init.method,
      headers: {
        authorization: `Bearer ${key}`,
        ...(init.body ? { "content-type": "application/json" } : {}),
      },
      body: init.body ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(SPROUT_TIMEOUT_MS),
    });
    // One patient retry on rate limiting; anything else surfaces.
    if (res.status === 429 && attempt === 0) {
      const retryAfter = parseInt(res.headers.get("retry-after") || "", 10);
      await new Promise((r) => setTimeout(r, (Number.isFinite(retryAfter) ? retryAfter : 30) * 1000));
      continue;
    }
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new SproutError(`Sprout ${init.method} ${path} → ${res.status}: ${text.slice(0, 300)}`, res.status);
    }
    return (await res.json()) as T;
  }
}

/** Every profile connected in the Sprout org. */
export async function listSproutProfiles(): Promise<SproutProfile[]> {
  const body = await sproutRequest<{
    data: Array<{ customer_profile_id: number | string; network_type: string; name?: string; native_name?: string; native_id?: string }>;
  }>(`/${customerId()}/metadata/customer`, { method: "GET" });
  return (body.data ?? []).map((p) => ({
    customerProfileId: String(p.customer_profile_id),
    networkType: p.network_type,
    name: p.name ?? null,
    nativeName: p.native_name ?? null,
    nativeId: p.native_id ?? null,
  }));
}

export const SPROUT_POST_METRICS = [
  "lifetime.impressions",
  "lifetime.impressions_unique",
  "lifetime.video_views",
  "lifetime.likes",
  "lifetime.comments_count",
  "lifetime.shares_count",
] as const;

/** Sprout's created_time filter wants `YYYY-MM-DDTHH:MM:SS` (no zone, no ms). */
function sproutTime(d: Date): string {
  return d.toISOString().slice(0, 19);
}

/**
 * Lifetime analytics for every post the given profiles published in
 * [since, until]. Pages through all results. `profileIds.length` must be
 * ≤ SPROUT_MAX_PROFILES_PER_REQUEST.
 */
export async function fetchSproutPostAnalytics(profileIds: string[], since: Date, until: Date): Promise<SproutPost[]> {
  if (profileIds.length === 0) return [];
  if (profileIds.length > SPROUT_MAX_PROFILES_PER_REQUEST) {
    throw new Error(`fetchSproutPostAnalytics: ${profileIds.length} profiles > ${SPROUT_MAX_PROFILES_PER_REQUEST}`);
  }
  const out: SproutPost[] = [];
  for (let page = 1; ; page++) {
    const body = await sproutRequest<{
      data?: Array<{
        customer_profile_id: number | string;
        guid: string;
        perma_link?: string;
        post_type?: string;
        created_time: string;
        metrics?: Record<string, number | null>;
      }>;
      paging?: { current_page: number; total_pages: number };
    }>(`/${customerId()}/analytics/posts`, {
      method: "POST",
      body: {
        filters: [
          `customer_profile_id.eq(${profileIds.join(", ")})`,
          `created_time.in(${sproutTime(since)}..${sproutTime(until)})`,
        ],
        fields: ["created_time", "perma_link", "guid", "post_type", "customer_profile_id"],
        metrics: SPROUT_POST_METRICS,
        limit: PAGE_SIZE,
        page,
      },
    });
    for (const p of body.data ?? []) {
      out.push({
        customerProfileId: String(p.customer_profile_id),
        guid: p.guid,
        permaLink: p.perma_link ?? null,
        postType: p.post_type ?? null,
        createdTime: p.created_time,
        metrics: p.metrics ?? {},
      });
    }
    const totalPages = body.paging?.total_pages ?? 1;
    if (page >= totalPages || (body.data ?? []).length === 0) break;
  }
  return out;
}
