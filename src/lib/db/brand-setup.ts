import { and, count, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { accounts, brandWatermarks, formats } from "@/lib/db/schema";
import type { BrandSetupCounts } from "@/lib/brand-setup/hints";

/** How much of each setup section a brand has (brand-setup M1). Three small counts. */
export async function getBrandSetupCounts(
  brandId: string,
  brandSlug: string,
): Promise<BrandSetupCounts> {
  const [[a], [w], [f]] = await Promise.all([
    db
      .select({ n: count() })
      .from(accounts)
      .where(and(eq(accounts.brandId, brandId), eq(accounts.isActive, true))),
    db.select({ n: count() }).from(brandWatermarks).where(eq(brandWatermarks.brandId, brandId)),
    db.select({ n: count() }).from(formats).where(eq(formats.brand, brandSlug)),
  ]);
  return {
    accounts: Number(a?.n ?? 0),
    brandAssets: Number(w?.n ?? 0),
    formats: Number(f?.n ?? 0),
  };
}
