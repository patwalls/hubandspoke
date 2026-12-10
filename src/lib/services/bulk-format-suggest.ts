// "Suggest formats" (posts-find-their-format M3): sort a brand's recent
// published posts with no format into its formats, store the picks in
// `format_suggestions`, and let people accept them in bulk from the Formats
// page. Rules and prompt in @/lib/formats/bulk-suggest; the LLM call in
// ./classify-post-formats. The sort runs on the worker (`format-suggest-brand`,
// enqueued when the review opens) — a brand has hundreds of posts and each
// batch is a model call.
import { format as fmtDate, subDays } from "date-fns";
import { and, desc, eq, inArray, isNotNull, isNull, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db";
import { accounts, formatSuggestions, formats, productionItems } from "@/lib/db/schema";
import { recordContentChanges } from "@/lib/services/content-revisions";
import { getFormatSuggestion } from "@/lib/services/format-suggestion";
import { classifyPostFormats } from "@/lib/services/classify-post-formats";
import { UNFORMATTED_WINDOW_DAYS } from "@/lib/formats/unformatted";
import {
  SUGGEST_BATCH,
  SUGGEST_EXAMPLES_PER_FORMAT,
  SUGGEST_MAX_POSTS,
  formatsKey,
  skillGist,
  type ClassifyFormat,
  type SuggestionRow,
} from "@/lib/formats/bulk-suggest";

/** Parallel model calls per run. */
const CONCURRENCY = 3;

/**
 * The brand's published posts with no format in the Content list's default
 * window — the same conditions as GET /api/formats/unformatted, so the count
 * on the Formats page, the Content list it links to and this review agree.
 */
export function unformattedPostsWhere(brand: string, now = new Date()): SQL {
  const since = fmtDate(subDays(now, UNFORMATTED_WINDOW_DAYS), "yyyy-MM-dd");
  return and(
    eq(productionItems.brand, brand),
    eq(productionItems.status, "Published"),
    isNotNull(productionItems.publishedDate),
    sql`${productionItems.publishedDate} >= ${since}`,
    isNull(productionItems.format),
    isNull(productionItems.deletedAt),
    sql`(${productionItems.accountId} IS NOT NULL OR ${productionItems.sourceType} = 'source_recording')`,
  )!;
}

async function brandFormats(brand: string) {
  return db
    .select({ name: formats.name, instructions: formats.instructions })
    .from(formats)
    .where(eq(formats.brand, brand));
}

export interface SuggestRunResult {
  sorted: number;
  structural: number;
  ai: number;
  noFit: number;
  failedBatches: number;
}

/**
 * Sort every unformatted post that has no current suggestion (none yet, or
 * one made against a different format list). Idempotent: a second run finds
 * nothing to do. A failed model batch leaves its posts for the next run.
 */
export async function suggestFormatsForBrand(
  brand: string,
  deps: { classify?: typeof classifyPostFormats; signal?: AbortSignal } = {},
): Promise<SuggestRunResult> {
  const result: SuggestRunResult = { sorted: 0, structural: 0, ai: 0, noFit: 0, failedBatches: 0 };
  const fmts = await brandFormats(brand);
  if (fmts.length === 0) return result;
  const names = fmts.map((f) => f.name);
  const key = formatsKey(names);

  const posts = await db
    .select({
      id: productionItems.id,
      brand: productionItems.brand,
      format: productionItems.format,
      title: productionItems.title,
      contentBody: productionItems.contentBody,
      publishedDate: productionItems.publishedDate,
      accountId: productionItems.accountId,
      postType: productionItems.postType,
      account: accounts.handle,
    })
    .from(productionItems)
    .leftJoin(accounts, eq(accounts.id, productionItems.accountId))
    .leftJoin(formatSuggestions, eq(formatSuggestions.productionItemId, productionItems.id))
    .where(
      and(
        unformattedPostsWhere(brand),
        sql`(${formatSuggestions.productionItemId} IS NULL OR ${formatSuggestions.formatsKey} <> ${key})`,
      ),
    )
    .orderBy(desc(productionItems.publishedDate))
    .limit(SUGGEST_MAX_POSTS);
  if (posts.length === 0) return result;

  const store = async (
    id: string,
    formatName: string | null,
    reason: "copy" | "usual" | "ai",
    why: string | null,
  ) => {
    await db
      .insert(formatSuggestions)
      .values({ productionItemId: id, brand, formatName, reason, why, formatsKey: key })
      .onConflictDoUpdate({
        target: formatSuggestions.productionItemId,
        set: { formatName, reason, why, formatsKey: key, dismissedAt: null, createdAt: new Date() },
      });
    result.sorted++;
  };

  // 1. The structural rules — free, and what a curator would pick anyway.
  const forModel: typeof posts = [];
  for (const p of posts) {
    if (deps.signal?.aborted) return result;
    const s = await getFormatSuggestion(p, names);
    if (s) {
      await store(p.id, s.name, s.reason, null);
      result.structural++;
    } else {
      forModel.push(p);
    }
  }
  if (forModel.length === 0) return result;

  // 2. The model, with each format's Skill and posts already in it.
  const examples = await db.execute<{
    format: string;
    post_type: string | null;
    account: string | null;
    title: string | null;
  }>(sql`
    SELECT format, post_type, account, title FROM (
      SELECT p.format, p.post_type, a.handle AS account, p.title,
             row_number() OVER (PARTITION BY p.format ORDER BY p.published_date DESC NULLS LAST) AS rn
      FROM production_items p
      LEFT JOIN accounts a ON a.id = p.account_id
      WHERE p.brand = ${brand} AND p.format IS NOT NULL AND p.deleted_at IS NULL
        AND p.status = 'Published'
    ) t WHERE rn <= ${SUGGEST_EXAMPLES_PER_FORMAT}
  `);
  const classifyFormats: ClassifyFormat[] = fmts.map((f) => ({
    name: f.name,
    skill: skillGist(f.instructions),
    examples: [...examples]
      .filter((e) => e.format === f.name)
      .map((e) => ({ postType: e.post_type, account: e.account, title: e.title })),
  }));

  const classify = deps.classify ?? classifyPostFormats;
  const answered = new Set<string>();
  const runPass = async (todo: typeof forModel) => {
    const batches: (typeof forModel)[] = [];
    for (let i = 0; i < todo.length; i += SUGGEST_BATCH) batches.push(todo.slice(i, i + SUGGEST_BATCH));
    let next = 0;
    const worker = async () => {
      while (next < batches.length && !deps.signal?.aborted) {
        const batch = batches[next++];
        const r = await classify({
          formats: classifyFormats,
          posts: batch.map((p) => ({
            postType: p.postType,
            account: p.account,
            title: p.title,
            caption: p.contentBody,
          })),
          signal: deps.signal,
        });
        if (!r.ok) {
          result.failedBatches++;
          console.warn(`[format-suggest] ${brand}: batch failed: ${r.failure}`);
          continue;
        }
        for (const pick of r.picks) {
          const p = batch[pick.index];
          await store(p.id, pick.formatName, "ai", pick.why);
          answered.add(p.id);
          if (pick.formatName) result.ai++;
          else result.noFit++;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, batches.length) }, worker));
  };
  await runPass(forModel);
  // Once more for posts the model skipped or a failed batch dropped (a
  // malformed answer now and then, seen on real skill-leap batches).
  const missed = forModel.filter((p) => !answered.has(p.id));
  if (missed.length > 0 && !deps.signal?.aborted) await runPass(missed);
  return result;
}

export interface FormatSuggestionsView {
  /** Published posts with no format in the window. */
  unformatted: number;
  /** Posts the sort hasn't reached (none yet, or made against old formats). */
  unsorted: number;
  /** Posts sorted to "no format fits". */
  noFit: number;
  /** Suggestions people dismissed with Skip. */
  skipped: number;
  suggestions: SuggestionRow[];
}

/** The review: current, undismissed suggestions for still-unformatted posts. */
export async function listFormatSuggestions(brand: string): Promise<FormatSuggestionsView> {
  const names = (await brandFormats(brand)).map((f) => f.name);
  const key = formatsKey(names);
  const rows = await db
    .select({
      id: productionItems.id,
      title: productionItems.title,
      postType: productionItems.postType,
      publishedDate: productionItems.publishedDate,
      formatName: formatSuggestions.formatName,
      reason: formatSuggestions.reason,
      why: formatSuggestions.why,
      sKey: formatSuggestions.formatsKey,
      dismissedAt: formatSuggestions.dismissedAt,
    })
    .from(productionItems)
    .leftJoin(formatSuggestions, eq(formatSuggestions.productionItemId, productionItems.id))
    .where(unformattedPostsWhere(brand));
  const known = new Set(names);
  const view: FormatSuggestionsView = { unformatted: rows.length, unsorted: 0, noFit: 0, skipped: 0, suggestions: [] };
  for (const r of rows) {
    if (!r.sKey || r.sKey !== key) view.unsorted++;
    else if (r.dismissedAt) view.skipped++;
    else if (!r.formatName || !known.has(r.formatName)) view.noFit++;
    else
      view.suggestions.push({
        id: r.id,
        title: r.title,
        postType: r.postType,
        publishedDate: r.publishedDate,
        formatName: r.formatName,
        reason: r.reason as SuggestionRow["reason"],
        why: r.why,
      });
  }
  return view;
}

/**
 * Set the accepted formats. Each post must still be the brand's and still
 * have no format (a post someone set meanwhile is left alone); the format
 * must be one the brand has. Logged as a person's edit, like setting the
 * Format chip by hand — so it also teaches the "usual" rule.
 */
export async function acceptFormatSuggestions(args: {
  brand: string;
  picks: ReadonlyArray<{ id: string; formatName: string }>;
  userId: string | null;
}): Promise<{ accepted: number }> {
  const known = new Set((await brandFormats(args.brand)).map((f) => f.name));
  const picks = args.picks.filter((p) => known.has(p.formatName));
  if (picks.length === 0) return { accepted: 0 };
  let accepted = 0;
  await db.transaction(async (tx) => {
    for (const p of picks) {
      const [row] = await tx
        .update(productionItems)
        .set({ format: p.formatName, updatedAt: new Date() })
        .where(
          and(
            eq(productionItems.id, p.id),
            eq(productionItems.brand, args.brand),
            isNull(productionItems.format),
          ),
        )
        .returning({ id: productionItems.id });
      if (!row) continue;
      accepted++;
      await recordContentChanges({
        tx,
        contentItemId: p.id,
        userId: args.userId,
        source: { kind: "user" },
        changes: [
          { target: { kind: "production_item_field", field: "format" }, from: null, to: p.formatName },
        ],
      });
    }
    await tx.delete(formatSuggestions).where(
      inArray(
        formatSuggestions.productionItemId,
        picks.map((p) => p.id),
      ),
    );
  });
  return { accepted };
}

/** Skip: the post keeps no format and drops out of the review. */
export async function dismissFormatSuggestions(brand: string, ids: ReadonlyArray<string>): Promise<number> {
  if (ids.length === 0) return 0;
  const rows = await db
    .update(formatSuggestions)
    .set({ dismissedAt: new Date() })
    .where(and(eq(formatSuggestions.brand, brand), inArray(formatSuggestions.productionItemId, [...ids])))
    .returning({ id: formatSuggestions.productionItemId });
  return rows.length;
}

/** The post page's chip: a stored AI pick for this post, when still current. */
export async function storedAiSuggestion(
  itemId: string,
  brandFormatNames: ReadonlyArray<string>,
): Promise<{ name: string; why: string | null } | null> {
  const [row] = await db
    .select({
      formatName: formatSuggestions.formatName,
      formatsKey: formatSuggestions.formatsKey,
      dismissedAt: formatSuggestions.dismissedAt,
      why: formatSuggestions.why,
    })
    .from(formatSuggestions)
    .where(eq(formatSuggestions.productionItemId, itemId))
    .limit(1);
  if (!row || !row.formatName || row.dismissedAt) return null;
  if (row.formatsKey !== formatsKey(brandFormatNames)) return null;
  if (!brandFormatNames.includes(row.formatName)) return null;
  return { name: row.formatName, why: row.why };
}
