import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { contentComments } from "@/lib/db/schema";
import { requireBrandEdit, requireFeature } from "@/lib/auth-guards";
import { brandOfProductionItem } from "@/lib/brand-access";
import { useRequestedTitle } from "@/lib/services/clip-editor/title-requests";

interface RouteContext {
  params: Promise<{ id: string }>;
}

const MESSAGES: Record<string, string> = {
  no_request: "This comment doesn't ask for a title",
  not_a_clip: "This post's video wasn't made in the clip editor",
  no_slot: "The clip has more than one text on screen — change the title in the editor",
  conflict: "The clip was just saved somewhere else — try again",
};

/**
 * "Use this title" on a comment that asks for a new clip title
 * (titles-learn M2): writes the requested words into the clip's saved edit
 * where its title is. The client then opens the editor to re-export.
 * Same gates as saving in the editor: `clipEditor` flag + brand edit.
 */
export async function POST(_request: NextRequest, context: RouteContext) {
  const guard = await requireFeature("clipEditor");
  if (guard.response) return guard.response;
  const { id } = await context.params;
  const [comment] = await db
    .select({ itemId: contentComments.contentItemId })
    .from(contentComments)
    .where(eq(contentComments.id, id))
    .limit(1);
  const brandGuard = await requireBrandEdit(comment ? await brandOfProductionItem(comment.itemId) : null);
  if (brandGuard.response) return brandGuard.response;

  const result = await useRequestedTitle(id);
  if (result.ok) return NextResponse.json({ clipIdeaId: result.clipIdeaId, title: result.title });
  return NextResponse.json(
    { error: MESSAGES[result.reason], reason: result.reason },
    { status: result.reason === "conflict" ? 409 : 422 },
  );
}
