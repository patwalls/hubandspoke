import { NextRequest, NextResponse } from "next/server";
import { and, eq, isNull } from "drizzle-orm";
import { requireSession } from "@/lib/auth-guards";
import { db } from "@/lib/db";
import { productionItems } from "@/lib/db/schema";
import {
  getBrandReviewers,
  getFormatEditors,
  getHandInMention,
  getRenderedCoverAt,
  getSentToReviewBy,
} from "@/lib/handoff/queries";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * GET /api/production-items/[id]/handoff
 *
 * What the content page's handoff button needs (rules in
 * src/lib/handoff/pick.ts): you, the brand's reviewers (most approvals in 30
 * days first), who last sent this item to review, and who makes this
 * brand + format's posts (the comment box's "Comment & assign →"), and who
 * you @mention when you hand this brand's posts in (the comment box's prefill
 * after a move to Review, src/lib/handoff/hand-in-mention.ts), and where the
 * clip's picked cover plays (`coverAt`, "0:02", said in that note). Read-only; the handoff
 * itself is the usual PUT /api/production-items with status + editorUserId.
 */
export async function GET(_request: NextRequest, context: RouteContext) {
  const guard = await requireSession();
  if (guard.response) return guard.response;
  const me = guard.session.user.id ?? null;

  const { id } = await context.params;
  const [item] = await db
    .select({ brand: productionItems.brand, format: productionItems.format })
    .from(productionItems)
    .where(and(eq(productionItems.id, id), isNull(productionItems.deletedAt)))
    .limit(1);
  if (!item) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const [reviewers, sentToReviewBy, formatEditors, handInMention, coverAt] = await Promise.all([
    item.brand ? getBrandReviewers(item.brand) : Promise.resolve([]),
    getSentToReviewBy(id),
    item.brand && item.format ? getFormatEditors(item.brand, item.format) : Promise.resolve([]),
    me && item.brand ? getHandInMention(me, item.brand) : Promise.resolve(null),
    getRenderedCoverAt(id),
  ]);
  return NextResponse.json({ me, reviewers, sentToReviewBy, formatEditors, handInMention, coverAt });
}
