import { NextRequest, NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { requireBrandEdit } from "@/lib/auth-guards";
import { enqueue } from "@/jobs/enqueue";
import { listFormatSuggestions } from "@/lib/services/bulk-format-suggest";

// The Formats page's "Suggest formats" review (posts-find-their-format M3).
//   GET  /api/formats/suggestions?brand=  → the review: suggestions + counts,
//        and `sorting` while the worker's sort for this brand is queued/running.
//   POST /api/formats/suggestions {brand} → start the sort (worker task
//        `format-suggest-brand`) when posts are unsorted. jobKey dedupes.
// Edit access only: the review sets formats.

const jobKey = (brand: string) => `format-suggest:${brand}`;

async function sorting(brand: string): Promise<boolean> {
  try {
    const rows = await db.execute(
      sql`SELECT 1 FROM graphile_worker.jobs WHERE key = ${jobKey(brand)} AND attempts < max_attempts LIMIT 1`,
    );
    return rows.length > 0;
  } catch {
    return false;
  }
}

export async function GET(request: NextRequest) {
  const brand = (request.nextUrl.searchParams.get("brand") ?? "").trim();
  if (!brand) return NextResponse.json({ error: "brand is required" }, { status: 400 });
  const guard = await requireBrandEdit(brand);
  if (guard.response) return guard.response;
  try {
    const [view, isSorting] = await Promise.all([listFormatSuggestions(brand), sorting(brand)]);
    return NextResponse.json({ ...view, sorting: isSorting });
  } catch (err) {
    console.error("format suggestions failed:", err);
    return NextResponse.json({ error: "Couldn't load suggestions" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => ({}))) as { brand?: string };
  const brand = (body.brand ?? "").trim();
  if (!brand) return NextResponse.json({ error: "brand is required" }, { status: 400 });
  const guard = await requireBrandEdit(brand);
  if (guard.response) return guard.response;
  try {
    const view = await listFormatSuggestions(brand);
    if (view.unsorted === 0) return NextResponse.json({ started: false });
    await enqueue("format-suggest-brand", { brand }, { jobKey: jobKey(brand), maxAttempts: 2 });
    return NextResponse.json({ started: true });
  } catch (err) {
    console.error("format suggest start failed:", err);
    return NextResponse.json({ error: "Couldn't start suggesting" }, { status: 500 });
  }
}
