import { test, expect } from "@playwright/test";
import postgres from "postgres";

// Sorting the Content list (or searching it), opening a post and coming back
// used to drop you on the default newest-first list: the sort lived in the
// table's own state. It now rides in the URL (?sort=&dir=&q=).
test("Content list keeps its sort and search after a trip to a post", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  const stamp = Date.now();
  const handle = `e2e_sort_${stamp}`;
  const name = (i: number) => `E2E keep ${i} ${stamp}`;
  try {
    const [account] = await sql<{ id: string }[]>`
      INSERT INTO accounts (brand_id, platform, handle)
      SELECT id, 'youtube', ${handle} FROM brands WHERE slug = 'starter-story'
      RETURNING id`;
    // Newest first = 0,1,2,3,4. Most views first = 4,3,2,1,0.
    for (let i = 0; i < 5; i++) {
      await sql`
        INSERT INTO production_items (title, brand, account_id, post_type, status, views,
                                      published_date, published_at)
        VALUES (${name(i)}, 'starter-story', ${account.id}, 'youtube_shorts', 'Published',
                ${1000 * (i + 1)}, current_date - ${i}::int, now() - make_interval(days => ${i}))`;
    }

    // A range only this run asks for (the report is cached per params).
    const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
    await page.goto(`/starter-story/content?startDate=${day(-30)}&endDate=${day(1 + (stamp % 600))}`);
    const popup = page.getByRole("dialog", { name: "What's new" });
    await popup.getByRole("button", { name: "Got it" }).click({ timeout: 5_000 }).catch(() => {});

    const rows = page.locator("tbody tr", { hasText: `${stamp}` });
    await expect(rows).toHaveCount(5, { timeout: 15_000 });
    await expect(rows.first()).toContainText(name(0));

    // Sort by Views (high to low) and narrow with the search box.
    await page.getByRole("columnheader", { name: /^Views/ }).click();
    await expect(page).toHaveURL(/[?&]sort=views/);
    await expect(rows.first()).toContainText(name(4));
    await page.getByPlaceholder("Search title, format, platform…").fill(`${stamp}`);
    await expect(page).toHaveURL(new RegExp(`[?&]q=${stamp}`));

    // Open a post, come back.
    await page.getByRole("link", { name: name(2) }).click();
    await page.waitForURL(/\/starter-story\/content\/[0-9a-f-]{36}/);
    await page.goBack();
    await page.waitForURL(/\/starter-story\/content\?/);

    await expect(rows).toHaveCount(5, { timeout: 15_000 });
    await expect(rows.first()).toContainText(name(4));
    await expect(rows.last()).toContainText(name(0));
    await expect(page.getByPlaceholder("Search title, format, platform…")).toHaveValue(`${stamp}`);
    await expect(page.getByRole("columnheader", { name: /^Views/ })).toContainText("↓");

    // The moment worth seeing: back on the list, still sorted by Views.
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT, fullPage: true });
  } finally {
    await sql`DELETE FROM production_items WHERE title LIKE ${`E2E keep % ${stamp}`}`;
    await sql`DELETE FROM accounts WHERE handle = ${handle}`;
    await sql.end();
  }
});
