import { NextRequest, NextResponse } from "next/server";
import { count, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { formats, productionItems } from "@/lib/db/schema";
import { requireSession } from "@/lib/auth-guards";
import { unformattedPostsWhere } from "@/lib/services/bulk-format-suggest";

// GET /api/formats/unformatted?brand=<slug>
// How many of the brand's published posts in the Content list's default
// window have no format (posts-find-their-format M1). Same conditions as
// the Suggest formats review (unformattedPostsWhere) and getContentReport, so the Formats page's count matches the list its
// link opens (`?format=(No Format)`).
export async function GET(request: NextRequest) {
  const guard = await requireSession();
  if (guard.response) return guard.response;
  const brand = (request.nextUrl.searchParams.get("brand") ?? "").trim();
  if (!brand) return NextResponse.json({ error: "brand is required" }, { status: 400 });
  try {
    const [[posts], [fmts]] = await Promise.all([
      db.select({ n: count() }).from(productionItems).where(unformattedPostsWhere(brand)),
      db.select({ n: count() }).from(formats).where(eq(formats.brand, brand)),
    ]);
    return NextResponse.json({ count: posts?.n ?? 0, formatCount: fmts?.n ?? 0 });
  } catch (err) {
    console.error("unformatted count failed:", err);
    return NextResponse.json({ error: "Couldn't count posts" }, { status: 500 });
  }
}
