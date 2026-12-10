import { NextRequest, NextResponse } from "next/server";
import { and, count, eq, gte, isNotNull, isNull, sql } from "drizzle-orm";
import { format, subDays } from "date-fns";
import { db } from "@/lib/db";
import { formats, productionItems } from "@/lib/db/schema";
import { requireSession } from "@/lib/auth-guards";
import { UNFORMATTED_WINDOW_DAYS } from "@/lib/formats/unformatted";

// GET /api/formats/unformatted?brand=<slug>
// How many of the brand's published posts in the Content list's default
// window have no format (posts-find-their-format M1). Same base conditions
// as getContentReport, so the Formats page's count matches the list its
// link opens (`?format=(No Format)`).
export async function GET(request: NextRequest) {
  const guard = await requireSession();
  if (guard.response) return guard.response;
  const brand = (request.nextUrl.searchParams.get("brand") ?? "").trim();
  if (!brand) return NextResponse.json({ error: "brand is required" }, { status: 400 });
  const since = format(subDays(new Date(), UNFORMATTED_WINDOW_DAYS), "yyyy-MM-dd");
  try {
    const [[posts], [fmts]] = await Promise.all([
      db
        .select({ n: count() })
        .from(productionItems)
        .where(
          and(
            eq(productionItems.brand, brand),
            eq(productionItems.status, "Published"),
            isNotNull(productionItems.publishedDate),
            gte(productionItems.publishedDate, since),
            isNull(productionItems.format),
            isNull(productionItems.deletedAt),
            sql`(${productionItems.accountId} IS NOT NULL OR ${productionItems.sourceType} = 'source_recording')`,
          ),
        ),
      db.select({ n: count() }).from(formats).where(eq(formats.brand, brand)),
    ]);
    return NextResponse.json({ count: posts?.n ?? 0, formatCount: fmts?.n ?? 0 });
  } catch (err) {
    console.error("unformatted count failed:", err);
    return NextResponse.json({ error: "Couldn't count posts" }, { status: 500 });
  }
}
