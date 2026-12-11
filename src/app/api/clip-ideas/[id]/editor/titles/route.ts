import { NextRequest, NextResponse } from "next/server";
import { requireFeature, requireBrandEdit } from "@/lib/auth-guards";
import { brandOfClipIdea } from "@/lib/brand-access";
import { loadOrWriteTitleOptions } from "@/lib/services/clip-editor/title-options";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * Other titles for the clip editor's "Other titles" (titles-learn M3): the
 * stored ones, or — on an idea written before the hook writer returned them —
 * written once now (one Haiku call, ~2–4 s) and stored. `{ titles }`.
 */
export async function POST(_request: NextRequest, context: RouteContext) {
  const guard = await requireFeature("clipEditor");
  if (guard.response) return guard.response;
  const { id } = await context.params;
  const brandGuard = await requireBrandEdit(await brandOfClipIdea(id));
  if (brandGuard.response) return brandGuard.response;

  const res = await loadOrWriteTitleOptions(id);
  if (res.ok) return NextResponse.json({ titles: res.titles });
  if (res.reason === "not_found") return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (res.reason === "no_title") return NextResponse.json({ error: "This clip has no title to offer others for" }, { status: 422 });
  return NextResponse.json({ error: "Couldn't write other titles — try again" }, { status: 502 });
}
