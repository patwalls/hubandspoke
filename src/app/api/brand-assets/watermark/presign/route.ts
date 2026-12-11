import { NextRequest, NextResponse } from "next/server";
import { requireBrandEdit } from "@/lib/auth-guards";
import { fetchBrandBySlug } from "@/lib/db/brands";
import { getPresignedPutUrl } from "@/lib/s3";
import { watermarkKeyFor } from "@/lib/brand-setup/copy-assets";

const MAX_BYTES = 200 * 1024 * 1024; // 200 MB

const ALLOWED_RE =
  /^(application\/(zip|x-zip-compressed|octet-stream)|image\/(png|jpe?g|gif|webp|svg\+xml))$/;

export async function POST(request: NextRequest) {
  let body: {
    brand?: string;
    fileName?: string;
    contentType?: string;
    fileSize?: number;
  };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const { brand: brandSlug, fileName, contentType, fileSize } = body;

  if (!brandSlug || !fileName || !contentType || !fileSize || fileSize <= 0) {
    return NextResponse.json(
      { error: "brand, fileName, contentType, fileSize required" },
      { status: 400 }
    );
  }
  const guard = await requireBrandEdit(brandSlug);
  if (guard.response) return guard.response;
  if (fileSize > MAX_BYTES) {
    return NextResponse.json(
      { error: `File too large (max ${MAX_BYTES / 1024 / 1024} MB)` },
      { status: 413 }
    );
  }
  if (!ALLOWED_RE.test(contentType)) {
    return NextResponse.json(
      { error: "Only ZIP and image files are allowed" },
      { status: 400 }
    );
  }

  const brand = await fetchBrandBySlug(brandSlug);
  if (!brand) {
    return NextResponse.json({ error: "Unknown brand" }, { status: 400 });
  }

  const key = watermarkKeyFor(brand.slug, fileName);

  try {
    const uploadUrl = await getPresignedPutUrl(key, contentType, fileSize);
    return NextResponse.json({ uploadUrl, key });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
