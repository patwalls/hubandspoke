import { NextRequest, NextResponse } from "next/server";
import { requireBrandEdit } from "@/lib/auth-guards";
import { acceptFormatSuggestions } from "@/lib/services/bulk-format-suggest";
import { invalidateReportCaches } from "@/lib/invalidate-report-caches";

// POST /api/formats/suggestions/accept {brand, picks: [{id, formatName}]}
// Sets the accepted formats in bulk ("Suggest formats" review). Posts that
// got a format meanwhile, or another brand's posts, are left alone.
const MAX_PICKS = 500;

export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => ({}))) as {
    brand?: string;
    picks?: { id?: unknown; formatName?: unknown }[];
  };
  const brand = (body.brand ?? "").trim();
  if (!brand) return NextResponse.json({ error: "brand is required" }, { status: 400 });
  const guard = await requireBrandEdit(brand);
  if (guard.response) return guard.response;
  const picks = (Array.isArray(body.picks) ? body.picks : [])
    .filter((p): p is { id: string; formatName: string } => typeof p?.id === "string" && typeof p?.formatName === "string")
    .slice(0, MAX_PICKS);
  if (picks.length === 0) return NextResponse.json({ error: "Nothing to accept" }, { status: 400 });
  try {
    const r = await acceptFormatSuggestions({ brand, picks, userId: guard.session.user.id ?? null });
    if (r.accepted > 0) invalidateReportCaches({ brands: [brand] });
    return NextResponse.json(r);
  } catch (err) {
    console.error("format suggestions accept failed:", err);
    return NextResponse.json({ error: "Couldn't set the formats" }, { status: 500 });
  }
}
