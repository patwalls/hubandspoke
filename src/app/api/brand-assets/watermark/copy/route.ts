import { NextRequest, NextResponse } from "next/server";
import { requireBrandEdit } from "@/lib/auth-guards";
import { fetchBrandBySlug } from "@/lib/db/brands";
import { copyBrandWatermarks } from "@/lib/brand-setup/copy-assets";

/**
 * POST { brand, fromBrand } — copy every watermark file `fromBrand` has into
 * `brand` (brand-setup M3). Needs edit access to the target only: every
 * signed-in user can already see and download any brand's assets.
 */
export async function POST(request: NextRequest) {
  let body: { brand?: string; fromBrand?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const { brand: brandSlug, fromBrand } = body;
  if (!brandSlug || !fromBrand) {
    return NextResponse.json({ error: "brand and fromBrand required" }, { status: 400 });
  }
  if (brandSlug === fromBrand) {
    return NextResponse.json({ error: "Pick a different brand to copy from" }, { status: 400 });
  }

  const guard = await requireBrandEdit(brandSlug);
  if (guard.response) return guard.response;

  const [to, from] = await Promise.all([fetchBrandBySlug(brandSlug), fetchBrandBySlug(fromBrand)]);
  if (!to || !from) {
    return NextResponse.json({ error: "Unknown brand" }, { status: 400 });
  }

  try {
    const result = await copyBrandWatermarks({
      fromBrandId: from.id,
      toBrandId: to.id,
      toBrandSlug: to.slug,
    });
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Copy failed";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
