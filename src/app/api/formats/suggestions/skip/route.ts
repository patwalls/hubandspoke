import { NextRequest, NextResponse } from "next/server";
import { requireBrandEdit } from "@/lib/auth-guards";
import { dismissFormatSuggestions } from "@/lib/services/bulk-format-suggest";

// POST /api/formats/suggestions/skip {brand, ids}
// "Skip" in the Suggest formats review: the post keeps no format and drops
// out of the review (until the brand's format list changes).
export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => ({}))) as { brand?: string; ids?: unknown[] };
  const brand = (body.brand ?? "").trim();
  if (!brand) return NextResponse.json({ error: "brand is required" }, { status: 400 });
  const guard = await requireBrandEdit(brand);
  if (guard.response) return guard.response;
  const ids = (Array.isArray(body.ids) ? body.ids : []).filter((x): x is string => typeof x === "string").slice(0, 500);
  try {
    return NextResponse.json({ skipped: await dismissFormatSuggestions(brand, ids) });
  } catch (err) {
    console.error("format suggestions skip failed:", err);
    return NextResponse.json({ error: "Couldn't skip" }, { status: 500 });
  }
}
