import { test, expect } from "@playwright/test";
import postgres from "postgres";

// brand-setup M1: the Accounts sidebar says how much of each setup section
// the brand has ("4", or a muted "none yet"), plus a Formats row, so the
// person setting a brand up sees what's left without opening each section.
test.use({ viewport: { width: 1440, height: 900 } });

test("Accounts sidebar shows what each setup section holds", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  const marks: string[] = [];
  page.on("request", (req) => {
    if (!req.url().endsWith("/api/usage") || req.method() !== "POST") return;
    const mark = (req.postDataJSON() as { mark?: string } | null)?.mark;
    if (mark) marks.push(mark);
  });
  try {
    const stamp = Date.now();
    await sql`
      INSERT INTO accounts (brand_id, platform, handle)
      SELECT id, 'threads', ${`e2e-setup-${stamp}`} FROM brands WHERE slug = 'starter-story'`;
    const fmt = await page.request.post("/api/formats", {
      data: { name: `E2E Setup ${stamp}`, brand: "starter-story" },
    });
    expect(fmt.ok(), await fmt.text()).toBeTruthy();

    const [c] = await sql`
      SELECT
        (SELECT count(*)::int FROM accounts a JOIN brands b ON b.id = a.brand_id WHERE b.slug = 'starter-story' AND a.is_active) AS accounts,
        (SELECT count(*)::int FROM cross_post_rules WHERE brand = 'starter-story' AND active) AS rules,
        (SELECT count(*)::int FROM brand_watermarks w JOIN brands b ON b.id = w.brand_id WHERE b.slug = 'starter-story') AS assets,
        (SELECT count(*)::int FROM formats WHERE brand = 'starter-story') AS formats`;
    const text = (n: number) => (n > 0 ? String(n) : "none yet");

    await page.goto("/starter-story/accounts/statuses");
    const popup = page.getByRole("dialog", { name: "What's new" });
    await popup.getByRole("button", { name: "Got it" }).click({ timeout: 15_000 }).catch(() => {});
    await expect(popup).toBeHidden();

    const nav = page.getByRole("navigation", { name: "Brand setup" });
    await expect(nav.getByTestId("setup-hint-accounts")).toHaveText(text(c.accounts));
    await expect(nav.getByTestId("setup-hint-cross-posting")).toHaveText(text(c.rules));
    await expect(nav.getByTestId("setup-hint-brand-assets")).toHaveText(text(c.assets));
    await expect(nav.getByTestId("setup-hint-formats")).toHaveText(text(c.formats));
    // Sections without a count (Goals, Statuses…) show none.
    await expect(nav.getByRole("link", { name: "Statuses" })).toHaveText("Statuses");

    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT });

    await nav.getByRole("link", { name: /Brand assets/ }).click();
    await expect(page).toHaveURL(/\/starter-story\/accounts\/brand-assets$/);
    await expect
      .poll(() => marks)
      .toContain(`accounts:setup:brand-assets:${c.assets > 0 ? "set" : "empty"}`);
  } finally {
    await sql.end();
  }
});
