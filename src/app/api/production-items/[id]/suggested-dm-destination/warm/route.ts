import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { requireSession } from "@/lib/auth-guards";
import { db } from "@/lib/db";
import { productionItems } from "@/lib/db/schema";
import { enqueue } from "@/jobs/enqueue";
import { hasFreshDmSuggestion } from "@/lib/services/dm-destination-suggestion";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * POST /api/production-items/[id]/suggested-dm-destination/warm
 *
 * Called by the post page when an Instagram post without a DM keyword opens:
 * queues the suggested-destination pick on the worker (`dm-suggestion-warm`,
 * one job per post) so "+ Attach DM keyword" finds it ready. No LLM call in
 * the request; nothing queued when the post has a keyword, isn't Instagram,
 * or a matching suggestion is already stored. Always answers 200/204-ish JSON.
 */
export async function POST(_request: NextRequest, context: RouteContext) {
  const guard = await requireSession();
  if (guard.response) return guard.response;

  const { id } = await context.params;
  try {
    const [item] = await db
      .select({ postType: productionItems.postType, slug: productionItems.shortLinkSlug })
      .from(productionItems)
      .where(eq(productionItems.id, id))
      .limit(1);
    if (!item || item.slug || !item.postType?.startsWith("instagram_")) {
      return NextResponse.json({ queued: false });
    }
    if (await hasFreshDmSuggestion(id)) return NextResponse.json({ queued: false, ready: true });
    await enqueue(
      "dm-suggestion-warm",
      { productionItemId: id },
      { jobKey: `dm-suggestion-warm:${id}`, maxAttempts: 2 },
    );
    return NextResponse.json({ queued: true });
  } catch (err) {
    console.error("suggested-dm-destination/warm failed:", err);
    return NextResponse.json({ queued: false });
  }
}
