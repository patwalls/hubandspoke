import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { requireBrandEdit } from "@/lib/auth-guards";
import { brandOfProductionItem } from "@/lib/brand-access";
import { db } from "@/lib/db";
import { productionItems } from "@/lib/db/schema";
import { r2BucketName, buildKey, createMultipartUpload } from "@/lib/s3";

const MAX_BYTES = 5 * 1024 * 1024 * 1024; // 5 GB

export async function POST(request: NextRequest) {
  let body: {
    itemId?: string;
    fileName?: string;
    contentType?: string;
    fileSize?: number;
  };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const itemId = body.itemId?.trim();
  const fileName = body.fileName?.trim();
  const contentType = body.contentType?.trim();
  const fileSize = Number(body.fileSize);

  if (!itemId || !fileName || !contentType || !fileSize || fileSize <= 0) {
    return NextResponse.json(
      { error: "itemId, fileName, contentType, fileSize required" },
      { status: 400 },
    );
  }
  const guard = await requireBrandEdit(await brandOfProductionItem(itemId));
  if (guard.response) return guard.response;
  if (fileSize > MAX_BYTES) {
    return NextResponse.json(
      { error: "File too large (max 5 GB)" },
      { status: 413 },
    );
  }
  if (!/^(video|audio)\//.test(contentType)) {
    return NextResponse.json(
      { error: "contentType must be video/* or audio/*" },
      { status: 400 },
    );
  }

  const [item] = await db
    .select({ id: productionItems.id })
    .from(productionItems)
    .where(eq(productionItems.id, itemId));
  if (!item) {
    return NextResponse.json({ error: "Item not found" }, { status: 404 });
  }

  try {
    // Inside the try: a missing R2 config (e.g. a local .env.local without
    // R2_*) comes back as a JSON error the dialog can show, not a bare 500.
    const bucket = r2BucketName();
    const key = buildKey(itemId, fileName);
    const uploadId = await createMultipartUpload(key, contentType, bucket);
    return NextResponse.json({ uploadId, key, bucket });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
