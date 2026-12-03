import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/auth-guards";
import { getDayPace } from "@/lib/day-pace/query";
import { clampTzOffset } from "@/lib/day-pace/pace";

// GET /api/reports/day-pace?brand=<slug>&tz=<getTimezoneOffset minutes> —
// the Production tile's "Today N · usual by now M" line (src/lib/day-pace/).
export async function GET(request: NextRequest) {
  const guard = await requireSession();
  if (guard.response) return guard.response;
  const brand = request.nextUrl.searchParams.get("brand");
  if (!brand) return NextResponse.json({ error: "brand is required" }, { status: 400 });
  const tz = clampTzOffset(request.nextUrl.searchParams.get("tz"));
  try {
    return NextResponse.json(await getDayPace(brand, tz));
  } catch (error) {
    console.error("Error building day pace:", error);
    return NextResponse.json({ error: "Failed to load day pace" }, { status: 500 });
  }
}
