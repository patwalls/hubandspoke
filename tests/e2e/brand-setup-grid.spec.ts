import { test, expect } from "@playwright/test";
import postgres from "postgres";

// brand-setup M2–M4: /all/accounts shows every brand's setup (accounts, brand
// assets, formats, sync health) in one grid; Brand assets can copy another
// brand's watermark files in.
test.use({ viewport: { width: 1440, height: 900 } });

async function dismissWhatsNew(page: import("@playwright/test").Page) {
  const popup = page.getByRole("dialog", { name: "What's new" });
  await popup.getByRole("button", { name: "Got it" }).click({ timeout: 10_000 }).catch(() => {});
  await expect(popup).toBeHidden();
}

test("All → Accounts shows each brand's setup and failing syncs", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  const handle = `e2e-grid-${Date.now()}`;
  try {
    await sql`
      INSERT INTO accounts (brand_id, platform, handle, last_content_sync_error)
      SELECT id, 'threads', ${handle}, 'Scrape Creators returned no data' FROM brands WHERE slug = 'starter-story'`;
    const counts = async () =>
      (
        await sql`
      SELECT
        (SELECT count(*)::int FROM accounts a JOIN brands b ON b.id = a.brand_id WHERE b.slug = 'starter-story' AND a.is_active AND a.deleted_at IS NULL) AS accounts,
        (SELECT count(*)::int FROM brand_watermarks w JOIN brands b ON b.id = w.brand_id WHERE b.slug = 'starter-story') AS assets,
        (SELECT count(*)::int FROM formats WHERE brand = 'starter-story') AS formats,
        (SELECT count(*)::int FROM brands WHERE NOT disabled) AS brands`
      )[0];
    const text = (n: number) => (n > 0 ? String(n) : "none yet");

    await page.goto("/all");
    await dismissWhatsNew(page);
    await page.getByRole("link", { name: "Accounts", exact: true }).click();
    await expect(page).toHaveURL(/\/all\/accounts$/);

    const grid = page.getByRole("table", { name: "Brand setup" });
    const row = grid.getByTestId("brand-setup-row-starter-story");
    // Other specs add accounts/formats in parallel: read the DB and the page
    // together, reloading until they agree.
    await expect(async () => {
      const c = await counts();
      await expect(grid.locator("tbody tr")).toHaveCount(c.brands, { timeout: 1000 });
      await expect(row.getByTestId("cell-accounts")).toHaveText(text(c.accounts), { timeout: 1000 });
      await expect(row.getByTestId("cell-brand-assets")).toHaveText(text(c.assets), { timeout: 1000 });
      await expect(row.getByTestId("cell-formats")).toHaveText(text(c.formats), { timeout: 1000 });
    }).toPass({ timeout: 20_000, intervals: [500, 1000, 2000] });
    await expect(row.getByTestId("cell-sync")).toContainText("failing");
    await expect(row.getByTestId("cell-sync")).toContainText(`@${handle} · No data`);

    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT, fullPage: true });

    await row.getByTestId("cell-formats").getByRole("link").click();
    await expect(page).toHaveURL(/\/starter-story\/formats$/);
  } finally {
    await sql`DELETE FROM accounts WHERE handle = ${handle}`;
    await sql.end();
  }
});

test("Brand assets: Copy from… lists brands with files and adds the copied ones", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  const fileName = `e2e-copy-${Date.now()}.zip`;
  try {
    await sql`
      INSERT INTO brand_watermarks (brand_id, s3_key, file_name, size_bytes)
      SELECT id, ${`e2e/${fileName}`}, ${fileName}, 2048 FROM brands WHERE slug = 'matg'`;
    // S3 isn't reachable locally: answer the copy call the way the route does
    // (the copy itself is covered by copy-assets.integration.test.ts).
    let body: unknown = null;
    await page.route("**/api/brand-assets/watermark/copy", async (route) => {
      body = route.request().postDataJSON();
      await route.fulfill({
        json: {
          ok: true,
          copied: [{ id: "00000000-0000-4000-8000-000000000001", fileName, sizeBytes: 2048, createdAt: new Date().toISOString() }],
          skipped: 0,
        },
      });
    });

    await page.goto("/howfinity/accounts/brand-assets");
    await dismissWhatsNew(page);
    await page.getByRole("button", { name: /Copy from/ }).click();
    const item = page.getByRole("menuitem", { name: /Marketing Against The Grain/ });
    await expect(item).toBeVisible();
    await item.click();
    await expect(page.getByRole("status")).toContainText("Copied 1 file from");
    await expect(page.getByText(fileName)).toBeVisible();
    expect(body).toEqual({ brand: "howfinity", fromBrand: "matg" });
  } finally {
    await sql`DELETE FROM brand_watermarks WHERE file_name = ${fileName}`;
    await sql.end();
  }
});
