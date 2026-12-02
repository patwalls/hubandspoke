import { and, asc, desc, eq, ilike, inArray, isNotNull, isNull, lt, gt, notInArray, or } from "drizzle-orm";
import { db } from "@/lib/db";
import { accounts, contentComments, contentDrafts, productionItemMedia, productionItems } from "@/lib/db/schema";
import { getPresignedGetUrl } from "@/lib/s3";
import {
  createTypefullyDraft,
  deleteTypefullyDraft,
  fetchTypefullyDraft,
  TypefullyApiError,
  typefullyPublishedUrl,
  uploadTypefullyMedia,
  type TypefullyDraft,
  type TypefullyPlatform,
} from "@/lib/typefully";
import { parseTypefullyDraftLinks, pickHandedInDraft, pickTypefullyMedia, planTypefullyPosts, typefullyExtension } from "@/lib/typefully-posts";
import { publishItemWithLink } from "@/lib/services/publish-item";
import { recordToolAction } from "@/lib/services/content-events";

/**
 * Typefully as the X / LinkedIn hand-off (idea 54205c, 2026-12-01).
 *
 * Until 2026-05 a draft was made only from `POST /api/production-items`;
 * X posts are now born as cross-posts / clip posts, so none were drafted
 * for 6 months. The trigger is now the state, not a create path:
 * every post in **Ready To Publish** on an account linked to a Typefully
 * social set gets one ready draft (text + media + X reply-CTA), and when
 * Typefully publishes it the post is marked Published with the live link.
 */

/** Wait this long after a post is made before drafting it,
 *  so the reply-CTA (written ~10 s after a cross-post is made) is in. */
export const DRAFT_SETTLE_MS = 2 * 60_000;
/** Older Ready To Publish posts are left alone (no surprise backlog). */
export const DRAFT_LOOKBACK_DAYS = 30;
const MAX_MEDIA_BYTES = 512 * 1024 * 1024;

const TYPEFULLY_POST_TYPES = ["x", "linkedin"] as const;

/** Ready To Publish posts that should have a Typefully draft and don't. */
export async function findPostsNeedingTypefullyDraft(now = new Date(), limit = 25): Promise<string[]> {
  const rows = await db
    .select({ id: productionItems.id })
    .from(productionItems)
    .innerJoin(accounts, eq(accounts.id, productionItems.accountId))
    .where(
      and(
        inArray(productionItems.postType, [...TYPEFULLY_POST_TYPES]),
        eq(productionItems.status, "Ready To Publish"),
        isNull(productionItems.publishedLink),
        isNull(productionItems.typefullyDraftId),
        isNull(productionItems.typefullyError),
        isNull(productionItems.deletedAt),
        isNotNull(accounts.typefullySocialSetId),
        isNull(accounts.deletedAt),
        lt(productionItems.createdAt, new Date(now.getTime() - DRAFT_SETTLE_MS)),
        gt(productionItems.createdAt, new Date(now.getTime() - DRAFT_LOOKBACK_DAYS * 86_400_000)),
      ),
    )
    .orderBy(asc(productionItems.createdAt))
    .limit(limit);
  return rows.map((r) => r.id);
}

/**
 * Handed-in drafts (2026-12-02). A writer who drafts an X thread in
 * Typefully herself hands it in as a comment with the draft's link
 * (`typefully.com/?a=<set>&d=<id>`) and moves the post to Review. We never
 * followed that draft, so the post had to be marked Published by hand, and
 * once it reached Ready To Publish the sweep would have made a second
 * draft of the same thread. Following the linked draft fixes both.
 */
export interface HandedInCandidate {
  id: string;
  socialSetId: number;
  bodies: string[];
}

/** X / LinkedIn posts not live yet, with no draft of ours, whose comments
 *  (last 30 days) link a Typefully draft. Oldest comment first per post. */
export async function findPostsWithHandedInTypefullyDraft(now = new Date(), limit = 10): Promise<HandedInCandidate[]> {
  const rows = await db
    .select({ id: productionItems.id, socialSetId: accounts.typefullySocialSetId, body: contentComments.body })
    .from(productionItems)
    .innerJoin(accounts, eq(accounts.id, productionItems.accountId))
    .innerJoin(contentComments, eq(contentComments.contentItemId, productionItems.id))
    .where(
      and(
        inArray(productionItems.postType, [...TYPEFULLY_POST_TYPES]),
        notInArray(productionItems.status, ["Published", "Killed"]),
        isNull(productionItems.publishedLink),
        isNull(productionItems.typefullyDraftId),
        isNull(productionItems.typefullyError),
        isNull(productionItems.deletedAt),
        isNotNull(accounts.typefullySocialSetId),
        isNull(accounts.deletedAt),
        ilike(contentComments.body, "%typefully.com/%"),
        gt(contentComments.createdAt, new Date(now.getTime() - DRAFT_LOOKBACK_DAYS * 86_400_000)),
      ),
    )
    .orderBy(asc(contentComments.createdAt))
    .limit(limit * 5);
  const byId = new Map<string, HandedInCandidate>();
  for (const r of rows) {
    if (r.socialSetId == null) continue;
    const c = byId.get(r.id) ?? { id: r.id, socialSetId: r.socialSetId, bodies: [] };
    c.bodies.push(r.body);
    byId.set(r.id, c);
  }
  return [...byId.values()].slice(0, limit);
}

export type AdoptOutcome =
  | { kind: "adopted"; draftId: number; published: boolean }
  | { kind: "skipped"; reason: string };

/**
 * Follow the Typefully draft a post was handed in with: store it as the
 * post's draft (so the sweep, the webhook and the leftover cleanup treat it
 * like one we made) and, if Typefully already posted it, mark the post
 * Published now. A link to another post's draft, another social set, or a
 * draft Typefully doesn't know (404) is left alone.
 */
export async function adoptHandedInTypefullyDraft(c: HandedInCandidate): Promise<AdoptOutcome> {
  const link = pickHandedInDraft(c.bodies.flatMap((b) => parseTypefullyDraftLinks(b)), c.socialSetId);
  if (!link) return { kind: "skipped", reason: "no draft link on this social set" };
  const owner = await postForTypefullyDraft(link.draftId);
  if (owner && owner !== c.id) return { kind: "skipped", reason: "draft belongs to another post" };

  let draft: TypefullyDraft;
  try {
    draft = await fetchTypefullyDraft({ socialSetId: c.socialSetId, draftId: link.draftId });
  } catch (err) {
    if (err instanceof TypefullyApiError && (err.status === 404 || err.status === 403)) {
      return { kind: "skipped", reason: `draft not found (${err.status})` };
    }
    throw err;
  }
  if (draft.social_set_id !== c.socialSetId) return { kind: "skipped", reason: "draft is on another social set" };

  // Only claim it if nobody did in the meantime (a second sweep, a click).
  const claimed = await db
    .update(productionItems)
    .set({
      typefullyDraftId: draft.id,
      typefullyStatus: draft.status,
      typefullyShareUrl: draft.share_url,
      typefullyPrivateUrl: draft.private_url,
      typefullyScheduledDate: draft.scheduled_date ? new Date(draft.scheduled_date) : null,
      typefullyPublishedAt: draft.published_at ? new Date(draft.published_at) : null,
    })
    .where(and(eq(productionItems.id, c.id), isNull(productionItems.typefullyDraftId)))
    .returning({ id: productionItems.id });
  if (claimed.length === 0) return { kind: "skipped", reason: "already has a draft" };

  await recordToolAction({
    contentItemId: c.id,
    userId: null,
    tool: "typefully",
    action: "draft_linked",
    status: "info",
    label: "Following the Typefully draft from the comments",
    url: draft.private_url ?? link.url,
  });
  const out = await syncTypefullyPublished(c.id, draft);
  return { kind: "adopted", draftId: draft.id, published: out.kind === "published" };
}

/** Posts with a Typefully draft that aren't marked live yet. */
export async function findPostsAwaitingTypefullyPublish(limit = 50): Promise<string[]> {
  const rows = await db
    .select({ id: productionItems.id })
    .from(productionItems)
    .where(
      and(
        isNotNull(productionItems.typefullyDraftId),
        isNull(productionItems.publishedLink),
        isNull(productionItems.deletedAt),
        notInArray(productionItems.status, ["Published", "Killed"]),
      ),
    )
    .orderBy(desc(productionItems.updatedAt))
    .limit(limit);
  return rows.map((r) => r.id);
}

/** Posts that went live (or were killed or deleted) here without Typefully,
 *  but still have a Typefully draft that nobody will post. */
export async function findLeftoverTypefullyDrafts(limit = 25): Promise<string[]> {
  const rows = await db
    .select({ id: productionItems.id })
    .from(productionItems)
    .innerJoin(accounts, eq(accounts.id, productionItems.accountId))
    .where(
      and(
        isNotNull(accounts.typefullySocialSetId),
        isNotNull(productionItems.typefullyDraftId),
        or(inArray(productionItems.status, ["Published", "Killed"]), isNotNull(productionItems.deletedAt)),
        or(isNull(productionItems.typefullyStatus), notInArray(productionItems.typefullyStatus, ["published", "publishing"])),
      ),
    )
    .orderBy(desc(productionItems.updatedAt))
    .limit(limit);
  return rows.map((r) => r.id);
}

export type CleanupOutcome =
  | { kind: "deleted"; was: string }
  | { kind: "kept"; reason: string };

/**
 * A post was published by hand (or killed / deleted) while its Typefully
 * draft sat there: delete the draft so nobody posts it twice and the
 * Typefully list only holds what's still to post. The draft is read first —
 * if Typefully itself posted it (or is posting it), it's kept and recorded.
 */
export async function cleanupLeftoverTypefullyDraft(productionItemId: string): Promise<CleanupOutcome> {
  const [item] = await db
    .select({
      id: productionItems.id,
      status: productionItems.status,
      deletedAt: productionItems.deletedAt,
      typefullyDraftId: productionItems.typefullyDraftId,
      editorUserId: productionItems.editorUserId,
      socialSetId: accounts.typefullySocialSetId,
    })
    .from(productionItems)
    .leftJoin(accounts, eq(accounts.id, productionItems.accountId))
    .where(eq(productionItems.id, productionItemId))
    .limit(1);
  if (!item?.typefullyDraftId) return { kind: "kept", reason: "no draft" };
  if (item.status !== "Published" && item.status !== "Killed" && !item.deletedAt) {
    return { kind: "kept", reason: `post is ${item.status}` };
  }
  if (!item.socialSetId) return { kind: "kept", reason: "no social set" };
  const draftId = item.typefullyDraftId;

  let was = "gone";
  try {
    const draft = await fetchTypefullyDraft({ socialSetId: item.socialSetId, draftId });
    if (draft.status === "published" || draft.status === "publishing") {
      await db
        .update(productionItems)
        .set({
          typefullyStatus: draft.status,
          typefullyPublishedAt: draft.published_at ? new Date(draft.published_at) : null,
        })
        .where(eq(productionItems.id, item.id));
      return { kind: "kept", reason: `Typefully ${draft.status} it` };
    }
    was = draft.status;
    await deleteTypefullyDraft({ socialSetId: item.socialSetId, draftId });
  } catch (err) {
    if (!(err instanceof TypefullyApiError && err.status === 404)) throw err;
  }

  // Same columns the `draft.deleted` webhook clears.
  await db
    .update(productionItems)
    .set({
      typefullyDraftId: null,
      typefullyStatus: null,
      typefullyShareUrl: null,
      typefullyPrivateUrl: null,
      typefullyScheduledDate: null,
      typefullyPublishedAt: null,
      typefullyError: null,
    })
    .where(eq(productionItems.id, item.id));
  if (was !== "gone") {
    await recordToolAction({
      contentItemId: item.id,
      userId: null,
      tool: "typefully",
      action: "draft_deleted",
      status: "success",
      label: item.status === "Published" ? "Typefully draft removed (posted by hand)" : "Typefully draft removed",
      url: null,
      meta: { draftId, was, postStatus: item.deletedAt ? "deleted" : item.status },
    });
  }
  return { kind: "deleted", was };
}

export type CreateDraftOutcome =
  | { kind: "created"; draftId: number; mediaCount: number }
  | { kind: "skipped"; reason: string };

/**
 * Make the Typefully draft for one post. Idempotent on `typefully_draft_id`.
 * A Typefully / media error is stored on `typefully_error` (the status pill
 * shows it, the sweep stops retrying, Re-run clears it) and re-thrown.
 */
export async function createTypefullyDraftForPost(
  productionItemId: string,
  opts: { signal?: AbortSignal; log?: (msg: string) => void } = {},
): Promise<CreateDraftOutcome> {
  const log = opts.log ?? (() => {});
  const [item] = await db
    .select({
      id: productionItems.id,
      title: productionItems.title,
      postType: productionItems.postType,
      contentBody: productionItems.contentBody,
      publishedLink: productionItems.publishedLink,
      typefullyDraftId: productionItems.typefullyDraftId,
      accountId: productionItems.accountId,
      editorUserId: productionItems.editorUserId,
      deletedAt: productionItems.deletedAt,
      socialSetId: accounts.typefullySocialSetId,
    })
    .from(productionItems)
    .leftJoin(accounts, eq(accounts.id, productionItems.accountId))
    .where(eq(productionItems.id, productionItemId))
    .limit(1);

  if (!item || item.deletedAt) return { kind: "skipped", reason: "not found" };
  if (item.typefullyDraftId) return { kind: "skipped", reason: `already has draft ${item.typefullyDraftId}` };
  if (item.postType !== "x" && item.postType !== "linkedin") return { kind: "skipped", reason: `postType=${item.postType}` };
  if (item.publishedLink) return { kind: "skipped", reason: "already published" };
  if (!item.socialSetId) return { kind: "skipped", reason: "account has no typefullySocialSetId" };
  const platform = item.postType as TypefullyPlatform;
  const socialSetId = item.socialSetId;

  try {
    const [draft] = await db
      .select({ content: contentDrafts.content })
      .from(contentDrafts)
      .where(and(eq(contentDrafts.productionItemId, item.id), eq(contentDrafts.isCurrent, true)))
      .limit(1);
    const posts = planTypefullyPosts({
      postType: platform,
      draftContent: (draft?.content as Record<string, unknown> | undefined) ?? null,
      contentBody: item.contentBody,
      title: item.title,
    });

    const mediaRows = await db
      .select({
        index: productionItemMedia.index,
        kind: productionItemMedia.kind,
        contentType: productionItemMedia.contentType,
        s3Key: productionItemMedia.s3Key,
        s3Bucket: productionItemMedia.s3Bucket,
        sizeBytes: productionItemMedia.sizeBytes,
      })
      .from(productionItemMedia)
      .where(eq(productionItemMedia.productionItemId, item.id));
    const mediaIds: string[] = [];
    for (const m of pickTypefullyMedia(mediaRows)) {
      if (m.sizeBytes && m.sizeBytes > MAX_MEDIA_BYTES) throw new Error(`media ${m.s3Key} is ${m.sizeBytes} bytes — too big to send`);
      const url = await getPresignedGetUrl(m.s3Key, 900, { bucket: m.s3Bucket });
      const res = await fetch(url, { signal: opts.signal });
      if (!res.ok) throw new Error(`media download failed: HTTP ${res.status}`);
      const bytes = await res.arrayBuffer();
      mediaIds.push(
        await uploadTypefullyMedia({
          socialSetId,
          fileName: `post-${m.index}.${typefullyExtension(m.contentType)}`,
          bytes,
          signal: opts.signal,
        }),
      );
      log(`[typefully] item ${item.id} media ${m.index} uploaded`);
    }

    const created = await createTypefullyDraft({
      socialSetId,
      platform,
      draftTitle: item.title ?? undefined,
      posts: posts.map((p) => ({ text: p.text, mediaIds: p.withMedia ? mediaIds : undefined })),
    });
    await writeDraftColumns(item.id, created);
    await recordToolAction({
      contentItemId: item.id,
      userId: item.editorUserId ?? null,
      tool: "typefully",
      action: "draft_created",
      status: "success",
      label: "Draft ready in Typefully",
      url: created.private_url ?? created.share_url ?? null,
      meta: { platform, draftStatus: created.status, posts: posts.length, media: mediaIds.length },
    });
    return { kind: "created", draftId: created.id, mediaCount: mediaIds.length };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await db
      .update(productionItems)
      .set({ typefullyError: msg.slice(0, 500) })
      .where(eq(productionItems.id, item.id));
    throw err;
  }
}

async function writeDraftColumns(id: string, d: TypefullyDraft): Promise<void> {
  await db
    .update(productionItems)
    .set({
      typefullyDraftId: d.id,
      typefullyStatus: d.status,
      typefullyShareUrl: d.share_url,
      typefullyPrivateUrl: d.private_url,
      typefullyScheduledDate: d.scheduled_date ? new Date(d.scheduled_date) : null,
      typefullyPublishedAt: d.published_at ? new Date(d.published_at) : null,
      typefullyError: null,
    })
    .where(eq(productionItems.id, id));
}

export type PublishCheckOutcome =
  | { kind: "published"; link: string; brand: string | null }
  | { kind: "not-yet"; status: string }
  | { kind: "skipped"; reason: string }
  | { kind: "failed"; reason: string };

/**
 * If Typefully has published this post's draft, mark the post Published
 * with the live link (same write as the Publish dialog). Pass the draft
 * when the caller already has it (webhook body); otherwise it's fetched.
 */
export async function syncTypefullyPublished(
  productionItemId: string,
  given?: TypefullyDraft,
): Promise<PublishCheckOutcome> {
  const [item] = await db
    .select({
      id: productionItems.id,
      postType: productionItems.postType,
      publishedLink: productionItems.publishedLink,
      status: productionItems.status,
      typefullyDraftId: productionItems.typefullyDraftId,
      editorUserId: productionItems.editorUserId,
      socialSetId: accounts.typefullySocialSetId,
    })
    .from(productionItems)
    .leftJoin(accounts, eq(accounts.id, productionItems.accountId))
    .where(eq(productionItems.id, productionItemId))
    .limit(1);
  if (!item?.typefullyDraftId) return { kind: "skipped", reason: "no draft" };
  if (item.postType !== "x" && item.postType !== "linkedin") return { kind: "skipped", reason: `postType=${item.postType}` };

  let draft = given;
  // A webhook body may not carry the URLs yet; the API's copy does.
  if (!draft || (draft.status === "published" && !typefullyPublishedUrl(draft, item.postType))) {
    const setId = draft?.social_set_id ?? item.socialSetId;
    if (!setId) return { kind: "skipped", reason: "no social set" };
    draft = await fetchTypefullyDraft({ socialSetId: setId, draftId: item.typefullyDraftId });
  }

  await db
    .update(productionItems)
    .set({
      typefullyStatus: draft.status,
      typefullyScheduledDate: draft.scheduled_date ? new Date(draft.scheduled_date) : null,
      typefullyPublishedAt: draft.published_at ? new Date(draft.published_at) : null,
    })
    .where(eq(productionItems.id, item.id));

  const link = draft.status === "published" ? typefullyPublishedUrl(draft, item.postType) : null;
  if (!link) return { kind: "not-yet", status: draft.status };
  if (item.publishedLink || item.status === "Published") return { kind: "skipped", reason: "already published" };

  const result = await publishItemWithLink({
    id: item.id,
    link,
    actorUserId: null,
    source: { kind: "tool", tool: "typefully" },
    publishedDate: draft.published_at ?? null,
  });
  if (!result.ok) {
    await db
      .update(productionItems)
      .set({ typefullyError: `Published in Typefully but couldn't mark it here: ${result.error}`.slice(0, 500) })
      .where(eq(productionItems.id, item.id));
    return { kind: "failed", reason: result.error };
  }
  await recordToolAction({
    contentItemId: item.id,
    userId: null,
    tool: "typefully",
    action: "published",
    status: "success",
    label: "Published from Typefully",
    url: link,
    meta: { platform: item.postType },
  });
  return { kind: "published", link, brand: result.item?.brand ?? null };
}

/** Find the post that owns a Typefully draft id. */
export async function postForTypefullyDraft(draftId: number): Promise<string | null> {
  const [row] = await db
    .select({ id: productionItems.id })
    .from(productionItems)
    .where(eq(productionItems.typefullyDraftId, draftId))
    .limit(1);
  return row?.id ?? null;
}
