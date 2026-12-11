import { describe, it, expect, vi, beforeEach } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { brandWatermarks } from "@/lib/db/schema";
import { fetchBrandBySlug } from "@/lib/db/brands";
import { cleanupWatermarkLater, createTestWatermark } from "@/test/factories";

const copyObject = vi.fn(async (_from: string, _to: string) => {});
vi.mock("@/lib/s3", () => ({ copyObject: (a: string, b: string) => copyObject(a, b) }));
const { copyBrandWatermarks } = await import("./copy-assets");

beforeEach(() => copyObject.mockClear());

async function ids() {
  const from = (await fetchBrandBySlug("matg"))!;
  const to = (await fetchBrandBySlug("my-first-million"))!;
  return { fromBrandId: from.id, toBrandId: to.id, toBrandSlug: to.slug };
}

describe("copyBrandWatermarks", () => {
  it("copies each file to the target brand's own S3 key, and a second run adds nothing", async () => {
    const opts = await ids();
    const src = await createTestWatermark({ brand: "matg", sizeBytes: 999 });

    const first = await copyBrandWatermarks(opts);
    first.copied.forEach((c) => cleanupWatermarkLater(c.id));
    const mine = first.copied.find((c) => c.fileName === src.fileName)!;
    expect(mine.sizeBytes).toBe(999);

    const [row] = await db.select().from(brandWatermarks).where(eq(brandWatermarks.id, mine.id));
    expect(row.brandId).toBe(opts.toBrandId);
    // Its own object, under the target brand: deleting it must not delete matg's file.
    expect(row.s3Key).not.toBe(src.s3Key);
    expect(row.s3Key).toContain("/brand-watermarks/my-first-million/");
    expect(copyObject).toHaveBeenCalledWith(src.s3Key, row.s3Key);

    copyObject.mockClear();
    const second = await copyBrandWatermarks(opts);
    second.copied.forEach((c) => cleanupWatermarkLater(c.id));
    expect(second.copied).toEqual([]);
    expect(second.skipped).toBeGreaterThanOrEqual(1);
    expect(copyObject).not.toHaveBeenCalled();
  });

  it("copying a brand onto itself does nothing", async () => {
    const opts = await ids();
    const res = await copyBrandWatermarks({ ...opts, fromBrandId: opts.toBrandId });
    expect(res).toEqual({ copied: [], skipped: 0 });
  });
});
