import { and, asc, count, eq, isNull } from "drizzle-orm";
import { db } from "@/lib/db";
import { accounts, brands, brandWatermarks, formats } from "@/lib/db/schema";
import type { BrandSetupCounts } from "@/lib/brand-setup/hints";
import type { BrandSetupSource } from "@/lib/brand-setup/grid";

/**
 * An account counts toward setup when it's active and not deleted — the same
 * accounts the Accounts page lists (`getAccounts` hides `deleted_at`). A
 * deleted account can still have `is_active = true` (matg's old matgpod row,
 * 2026-12-10), so `is_active` alone over-counts.
 */
const liveAccount = and(eq(accounts.isActive, true), isNull(accounts.deletedAt));

/** How much of each setup section a brand has (brand-setup M1). Three small counts. */
export async function getBrandSetupCounts(
  brandId: string,
  brandSlug: string,
): Promise<BrandSetupCounts> {
  const [[a], [w], [f]] = await Promise.all([
    db
      .select({ n: count() })
      .from(accounts)
      .where(and(eq(accounts.brandId, brandId), liveAccount)),
    db.select({ n: count() }).from(brandWatermarks).where(eq(brandWatermarks.brandId, brandId)),
    db.select({ n: count() }).from(formats).where(eq(formats.brand, brandSlug)),
  ]);
  return {
    accounts: Number(a?.n ?? 0),
    brandAssets: Number(w?.n ?? 0),
    formats: Number(f?.n ?? 0),
  };
}

/**
 * Every enabled brand's setup, in nav order (brand-setup M2 + M4): the same
 * counts as the sidebar plus each live account's last sync errors. Four
 * queries for all brands, not four per brand.
 */
export async function getAllBrandsSetup(): Promise<BrandSetupSource[]> {
  const [brandRows, accountRows, watermarkRows, formatRows] = await Promise.all([
    db
      .select({ id: brands.id, slug: brands.slug, label: brands.label })
      .from(brands)
      .where(eq(brands.disabled, false))
      .orderBy(asc(brands.sortOrder), asc(brands.label)),
    db
      .select({
        brandId: accounts.brandId,
        platform: accounts.platform,
        handle: accounts.handle,
        lastRefreshError: accounts.lastRefreshError,
        lastContentSyncError: accounts.lastContentSyncError,
      })
      .from(accounts)
      .where(liveAccount)
      .orderBy(asc(accounts.platform), asc(accounts.handle)),
    db
      .select({ brandId: brandWatermarks.brandId, n: count() })
      .from(brandWatermarks)
      .groupBy(brandWatermarks.brandId),
    db.select({ brand: formats.brand, n: count() }).from(formats).groupBy(formats.brand),
  ]);

  const watermarks = new Map(watermarkRows.map((r) => [r.brandId, Number(r.n)]));
  const formatCounts = new Map(formatRows.map((r) => [r.brand, Number(r.n)]));
  return brandRows.map((b) => {
    const own = accountRows.filter((a) => a.brandId === b.id);
    return {
      slug: b.slug,
      label: b.label,
      counts: {
        accounts: own.length,
        brandAssets: watermarks.get(b.id) ?? 0,
        formats: formatCounts.get(b.slug) ?? 0,
      },
      accounts: own.map(({ platform, handle, lastRefreshError, lastContentSyncError }) => ({
        platform,
        handle,
        lastRefreshError,
        lastContentSyncError,
      })),
    };
  });
}
