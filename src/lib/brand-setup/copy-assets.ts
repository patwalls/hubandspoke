/**
 * Copy brand assets from another brand (brand-setup project M3). A new brand
 * in a family (Skill Leap, Howfinity under Futurepedia; the HubSpot brands)
 * often uses the same watermark files as a sibling — this copies every
 * watermark file the source brand has into the target brand.
 *
 * Each file is COPIED in S3 to the target brand's own prefix, never shared:
 * deleting a watermark deletes its S3 object (watermark/[id] DELETE), so two
 * rows on one key would let one brand delete the other's file.
 *
 * Idempotent: a file whose name the target already has is skipped, so a
 * second click (or a retry) adds nothing.
 */
import { randomUUID } from "crypto";
import { desc, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { brandWatermarks } from "@/lib/db/schema";
import { copyObject } from "@/lib/s3";

const PREFIX = (process.env.HUBANDSPOKE_S3_PREFIX || "hubandspoke/uploads").replace(/\/+$/, "");

/** Where a brand's watermark file lives in S3. Shared with the upload presign route. */
export function watermarkKeyFor(brandSlug: string, fileName: string): string {
  const safe =
    fileName
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80) || "watermarks.zip";
  return `${PREFIX}/brand-watermarks/${brandSlug}/${randomUUID()}-${safe}`;
}

export interface CopiedWatermark {
  id: string;
  fileName: string;
  sizeBytes: number | null;
  createdAt: string;
}

export async function copyBrandWatermarks(opts: {
  fromBrandId: string;
  toBrandId: string;
  toBrandSlug: string;
}): Promise<{ copied: CopiedWatermark[]; skipped: number }> {
  if (opts.fromBrandId === opts.toBrandId) return { copied: [], skipped: 0 };
  const [source, existing] = await Promise.all([
    db
      .select()
      .from(brandWatermarks)
      .where(eq(brandWatermarks.brandId, opts.fromBrandId))
      .orderBy(desc(brandWatermarks.createdAt)),
    db
      .select({ fileName: brandWatermarks.fileName })
      .from(brandWatermarks)
      .where(eq(brandWatermarks.brandId, opts.toBrandId)),
  ]);
  const have = new Set(existing.map((r) => r.fileName));
  const copied: CopiedWatermark[] = [];
  let skipped = 0;
  for (const wm of source) {
    if (have.has(wm.fileName)) {
      skipped++;
      continue;
    }
    const key = watermarkKeyFor(opts.toBrandSlug, wm.fileName);
    await copyObject(wm.s3Key, key);
    const [row] = await db
      .insert(brandWatermarks)
      .values({ brandId: opts.toBrandId, s3Key: key, fileName: wm.fileName, sizeBytes: wm.sizeBytes })
      .returning();
    have.add(wm.fileName);
    copied.push({
      id: row.id,
      fileName: row.fileName,
      sizeBytes: row.sizeBytes,
      createdAt: row.createdAt.toISOString(),
    });
  }
  return { copied, skipped };
}
