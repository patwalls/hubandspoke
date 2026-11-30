/**
 * Posts saved with a share-sheet short link (one-post-one-row M3): TikTok
 * `tiktok.com/t/…` / `vm.tiktok.com/…` and LinkedIn `lnkd.in/…`.
 *
 * A short link names no post, so the row has no `platform_content_id` and the
 * account sync can never match it to the post it fetched: the sync adds a
 * second, format-less row (21 of the 65 Starter Story TikToks pasted this way
 * by 2026-11-30) or the row sits on stale numbers.
 *
 * Each TikTok / LinkedIn sync follows those links first, the same way
 * `facebook-share-links.ts` follows Facebook's: the row gets the post's real
 * link and, when the link names one, its id, so the sync matches it from then
 * on. A row the sync already made for that post is merged into the saved one.
 * LinkedIn `ugcPost` links still carry no id the sync uses; those rows are
 * paired by publish time (`sync-twins-absorb.ts`), which runs after this.
 */

import { and, desc, eq, isNull, or, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { productionItems } from "@/lib/db/schema";
import {
  canonicalShortLinkTarget,
  derivePlatformContentId,
  isShortPostLink,
} from "@/lib/platform-url";
import { recordContentChanges } from "@/lib/services/content-revisions";
import { mergeProductionItems } from "@/lib/services/merge-production-items";

/** Bounds the requests one sync makes; a backlog clears over the next syncs. */
export const MAX_SHORT_LINKS_PER_SYNC = 40;
const MAX_REDIRECTS = 4;
const REQUEST_TIMEOUT_MS = 8_000;
const USER_AGENT = "HubAndSpoke-LinkResolver/1.0";

export type ShortLinkPostType = "tiktok" | "linkedin";

/** Follow a short link to the post it points at. Null when it doesn't get to one. */
export async function resolveShortPostLink(shortUrl: string): Promise<string | null> {
  let current = shortUrl;
  for (let hop = 0; hop < MAX_REDIRECTS; hop++) {
    let location: string | null;
    try {
      const res = await fetch(current, {
        redirect: "manual",
        headers: { "user-agent": USER_AGENT },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    } catch {
      return null;
    }
    if (!location) return null;
    const next = new URL(location, current).toString();
    const post = canonicalShortLinkTarget(next);
    if (post) return post;
    // Another short hop (vm.tiktok → tiktok.com/t → post) keeps going;
    // anything else (login wall, home page) is a dead end.
    if (!isShortPostLink(next)) return null;
    current = next;
  }
  return null;
}

export interface ShortLinkSweepResult {
  resolved: number;
  merged: number;
  failed: number;
}

const SHORT_LINK_LIKE = {
  tiktok: ["%tiktok.com/t/%", "%vm.tiktok.com/%", "%vt.tiktok.com/%"],
  linkedin: ["%lnkd.in/%"],
} as const;

export async function reconcileShortPostLinks(
  accountId: string,
  postType: ShortLinkPostType
): Promise<ShortLinkSweepResult> {
  const result: ShortLinkSweepResult = { resolved: 0, merged: 0, failed: 0 };

  const candidates = await db
    .select({
      id: productionItems.id,
      publishedLink: productionItems.publishedLink,
      thumbnail: productionItems.thumbnail,
    })
    .from(productionItems)
    .where(
      and(
        eq(productionItems.accountId, accountId),
        eq(productionItems.postType, postType),
        isNull(productionItems.platformContentId),
        isNull(productionItems.deletedAt),
        or(
          ...SHORT_LINK_LIKE[postType].map(
            (p) => sql`${productionItems.publishedLink} ILIKE ${p}`
          )
        )
      )
    )
    .orderBy(desc(productionItems.publishedDate))
    .limit(MAX_SHORT_LINKS_PER_SYNC);

  for (const row of candidates) {
    const shortLink = row.publishedLink;
    if (!isShortPostLink(shortLink)) continue;
    const canonical = await resolveShortPostLink(shortLink!);
    if (!canonical) {
      result.failed++;
      console.warn(`[short-post-links] could not resolve ${shortLink} item=${row.id}`);
      continue;
    }
    const contentId = derivePlatformContentId(postType, canonical);

    // Whoever already holds the id (the global unique index allows one live
    // row). Only a row the sync made on this account is ours to absorb; a row
    // a person made holds their work, so this one keeps no id and stays apart.
    let twin: typeof productionItems.$inferSelect | null = null;
    let idTaken = false;
    if (contentId) {
      const [holder] = await db
        .select()
        .from(productionItems)
        .where(
          and(eq(productionItems.platformContentId, contentId), isNull(productionItems.deletedAt))
        )
        .limit(1);
      if (holder) {
        if (holder.accountId === accountId && holder.createdVia === "sync:account-content") {
          twin = holder;
        } else {
          idTaken = true;
        }
      }
    }

    if (twin) {
      // Carries the higher views and the content id onto the saved row.
      const merge = await mergeProductionItems(row.id, twin.id, null, {
        forceKeeperId: row.id,
      });
      if (!merge.success) {
        result.failed++;
        console.error(`[short-post-links] merge failed item=${row.id}: ${merge.message}`);
        continue;
      }
      result.merged++;
    }

    await db.transaction(async (tx) => {
      await tx
        .update(productionItems)
        .set({
          publishedLink: canonical,
          ...(contentId && !twin && !idTaken ? { platformContentId: contentId } : {}),
          ...(twin
            ? {
                likes: twin.likes,
                comments: twin.comments,
                viewsEstimated: twin.viewsEstimated,
                lastPerformanceSyncAt: twin.lastPerformanceSyncAt,
                thumbnail: row.thumbnail ?? twin.thumbnail,
              }
            : {}),
          updatedAt: new Date(),
        })
        .where(eq(productionItems.id, row.id));
      await recordContentChanges({
        tx,
        contentItemId: row.id,
        userId: null,
        source: { kind: "sync", system: "account-content" },
        changes: [
          {
            target: { kind: "production_item_field", field: "publishedLink" },
            from: shortLink,
            to: canonical,
          },
        ],
      });
    });
    result.resolved++;
  }

  if (candidates.length > 0) {
    console.log(
      `[short-post-links] account=${accountId} type=${postType} resolved=${result.resolved} merged=${result.merged} failed=${result.failed}`
    );
  }
  return result;
}
