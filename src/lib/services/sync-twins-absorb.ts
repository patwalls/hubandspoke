/**
 * Rows the account sync already doubled (one-post-one-row M2).
 *
 * Before 2026-11-30 a LinkedIn or Facebook post published by pasting its link
 * came back from the sync under another id and got a second, format-less row
 * (see sync-publish-time-match.ts). New posts are now claimed by publish time;
 * this sweep folds the rows made before that into the person's row: the
 * person's row keeps its format, lineage, editor and comments, takes the
 * sync's numbers and the platform's id (so later syncs find it by id), and the
 * sync-made row is merged away (soft-deleted, children repointed).
 *
 * LinkedIn pairs by the time inside the ids first (M5, linkedin-id-time.ts):
 * exact, so it settles the posts publish time skipped as ambiguous.
 *
 * Runs at the start of each LinkedIn / Facebook account sync, bounded per run;
 * a backlog clears over the next syncs. Idempotent: a merged twin is deleted,
 * so it can't pair again.
 */

import { and, eq, inArray, isNotNull, isNull, ne } from "drizzle-orm";
import { db } from "@/lib/db";
import { productionItems } from "@/lib/db/schema";
import { mergeProductionItems } from "@/lib/services/merge-production-items";
import { linkedInIdTimesDisagree, pairByLinkedInIdTime } from "@/lib/services/linkedin-id-time";
import { recordContentChanges } from "@/lib/services/content-revisions";
import {
  pairSyncTwins,
  PUBLISH_TIME_MATCH_POST_TYPES,
} from "@/lib/services/sync-publish-time-match";

/** Bounds the merges one sync makes. */
export const MAX_TWIN_MERGES_PER_SYNC = 40;

export interface TwinSweepResult {
  merged: number;
  failed: number;
}

export async function absorbSyncTwins(accountId: string): Promise<TwinSweepResult> {
  const result: TwinSweepResult = { merged: 0, failed: 0 };
  const postTypes = [...PUBLISH_TIME_MATCH_POST_TYPES];

  const rows = await db
    .select({
      id: productionItems.id,
      postType: productionItems.postType,
      createdVia: productionItems.createdVia,
      status: productionItems.status,
      publishedAt: productionItems.publishedAt,
      publishedLink: productionItems.publishedLink,
      platformContentId: productionItems.platformContentId,
    })
    .from(productionItems)
    .where(
      and(
        eq(productionItems.accountId, accountId),
        inArray(productionItems.postType, postTypes),
        isNull(productionItems.deletedAt),
        isNotNull(productionItems.publishedAt),
        isNotNull(productionItems.createdVia)
      )
    );
  if (rows.length === 0) return result;

  for (const postType of postTypes) {
    if (result.merged + result.failed >= MAX_TWIN_MERGES_PER_SYNC) break;
    const ofType = rows.filter((r) => r.postType === postType);
    const syncRows = ofType.filter((r) => r.createdVia === "sync:account-content");
    const pastedRows = ofType.filter(
      (r) => r.createdVia !== "sync:account-content" && r.status === "Published"
    );
    if (syncRows.length === 0 || pastedRows.length === 0) continue;

    // LinkedIn: the time inside the ids first (exact; linkedin-id-time.ts),
    // then publish time for what's left.
    const pairs = new Map<string, string>();
    if (postType === "linkedin") {
      for (const [twinId, keeperId] of pairByLinkedInIdTime(
        syncRows.map((r) => ({ key: r.id, linkedInId: r.platformContentId })),
        pastedRows
      )) {
        pairs.set(twinId, keeperId);
      }
    }
    const claimed = new Set(pairs.values());
    const syncById = new Map(syncRows.map((r) => [r.id, r]));
    const pastedById = new Map(pastedRows.map((r) => [r.id, r]));
    for (const [twinId, keeperId] of pairSyncTwins(
      postType,
      syncRows.filter((r) => !pairs.has(r.id)),
      pastedRows.filter((r) => !claimed.has(r.id))
    )) {
      if (
        postType === "linkedin" &&
        linkedInIdTimesDisagree(
          syncById.get(twinId)?.platformContentId,
          pastedById.get(keeperId)?.publishedLink
        )
      ) {
        continue;
      }
      pairs.set(twinId, keeperId);
    }
    for (const [twinId, keeperId] of pairs) {
      if (result.merged + result.failed >= MAX_TWIN_MERGES_PER_SYNC) break;
      try {
        await absorbOne(keeperId, twinId);
        result.merged++;
      } catch (err) {
        result.failed++;
        console.error(
          `[sync-twins] merge failed keeper=${keeperId} twin=${twinId}:`,
          err instanceof Error ? err.message : err
        );
      }
    }
  }

  if (result.merged + result.failed > 0) {
    console.log(
      `[sync-twins] account=${accountId} merged=${result.merged} failed=${result.failed}`
    );
  }
  return result;
}

async function absorbOne(keeperId: string, twinId: string): Promise<void> {
  const [[keeper], [twin]] = await Promise.all([
    db.select().from(productionItems).where(eq(productionItems.id, keeperId)),
    db.select().from(productionItems).where(eq(productionItems.id, twinId)),
  ]);
  if (!keeper || !twin) throw new Error("row gone");

  const merge = await mergeProductionItems(keeper.id, twin.id, null, {
    forceKeeperId: keeper.id,
  });
  if (!merge.success) throw new Error(merge.message);

  // The merge carries views (the higher of the two) and clears the twin's id;
  // the rest of what the sync collected is copied here, and the person's row
  // takes the platform's id so the next sync matches it directly.
  await db.transaction(async (tx) => {
    await tx
      .update(productionItems)
      .set({
        ...(twin.platformContentId ? { platformContentId: twin.platformContentId } : {}),
        likes: twin.likes ?? keeper.likes,
        comments: twin.comments ?? keeper.comments,
        ...(twin.views != null && (keeper.views ?? 0) <= twin.views
          ? { viewsEstimated: twin.viewsEstimated }
          : {}),
        lastPerformanceSyncAt: twin.lastPerformanceSyncAt ?? keeper.lastPerformanceSyncAt,
        thumbnail: keeper.thumbnail ?? twin.thumbnail,
        updatedAt: new Date(),
      })
      .where(
        and(eq(productionItems.id, keeper.id), ne(productionItems.createdVia, "sync:account-content"))
      );
    if (twin.platformContentId && twin.platformContentId !== keeper.platformContentId) {
      await recordContentChanges({
        tx,
        contentItemId: keeper.id,
        userId: null,
        source: { kind: "sync", system: "account-content" },
        changes: [
          {
            target: { kind: "production_item_field", field: "platformContentId" },
            from: keeper.platformContentId,
            to: twin.platformContentId,
          },
        ],
      });
    }
  });
}
