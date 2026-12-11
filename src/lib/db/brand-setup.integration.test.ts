import { describe, it, expect } from "vitest";
import { createTestAccount } from "@/test/factories";
import { fetchBrandBySlug } from "@/lib/db/brands";
import { getAllBrandsSetup, getBrandSetupCounts } from "./brand-setup";

const BRAND = "starter-story";

async function counted() {
  const brand = (await fetchBrandBySlug(BRAND))!;
  const one = await getBrandSetupCounts(brand.id, BRAND);
  const row = (await getAllBrandsSetup()).find((r) => r.slug === BRAND)!;
  return { one, row };
}

describe("brand setup counts", () => {
  it("count only live accounts — a deleted account that is still marked active is not counted", async () => {
    const before = await counted();
    await createTestAccount({ brand: BRAND, isActive: true, deletedAt: new Date() });
    await createTestAccount({ brand: BRAND, isActive: false });
    const after = await counted();
    expect(after.one.accounts).toBe(before.one.accounts);
    expect(after.row.counts.accounts).toBe(before.row.counts.accounts);

    await createTestAccount({ brand: BRAND });
    const live = await counted();
    expect(live.one.accounts).toBe(before.one.accounts + 1);
    // The grid and the sidebar agree.
    expect(live.row.counts).toEqual(live.one);
  });

  it("the grid carries each live account's sync errors and lists every enabled brand", async () => {
    const acct = await createTestAccount({
      brand: BRAND,
      lastContentSyncError: "Scrape Creators returned no data",
    });
    const rows = await getAllBrandsSetup();
    const row = rows.find((r) => r.slug === BRAND)!;
    expect(row.accounts.find((a) => a.handle === acct.handle)?.lastContentSyncError).toBe(
      "Scrape Creators returned no data",
    );
    expect(new Set(rows.map((r) => r.slug)).size).toBe(rows.length);
  });
});
