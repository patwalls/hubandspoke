import { test, expect, type Page } from "@playwright/test";
import postgres from "postgres";

/**
 * The dashboard chart says which posts made a week:
 *  - the tooltip names the period's most-viewed post (and marks views that
 *    are estimated from likes),
 *  - a Stacked segment opens only that series' posts for the period,
 *  - a Per-<group> tile opens only that tile's posts.
 * The dashboard is filtered to one seeded account so the chart holds only
 * our posts, whatever else the dev DB has in it.
 */

async function seed(stamp: number) {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  const [account] = await sql<{ id: string }[]>`
    INSERT INTO accounts (brand_id, platform, handle)
    SELECT id, 'tiktok', ${`e2e_top_${stamp}`} FROM brands WHERE slug = 'starter-story'
    RETURNING id`;
  // Two posts a week, a quieter one and the week's top. The top post's
  // title has a line break, as real captions do.
  for (const days of [3, 10, 17]) {
    for (const [name, views, estimated] of [
      [`E2E quiet ${days} ${stamp}`, 100, false],
      [`E2E top ${days} ${stamp}\nsecond line`, 50_000 + days, days === 10],
    ] as const) {
      await sql`
        INSERT INTO production_items (title, brand, account_id, post_type, status, views, views_estimated, published_at, published_date)
        VALUES (${name}, 'starter-story', ${account.id}, 'tiktok', 'Published', ${views}, ${estimated},
                now() - make_interval(days => ${days}), (now() - make_interval(days => ${days}))::date)`;
    }
  }
  return { sql, accountId: account.id };
}

async function openCard(page: Page, accountId: string) {
  await page.goto(`/starter-story?viewType=weekly&accountId=${accountId}`);
  const popup = page.getByRole("dialog", { name: "What's new" });
  await popup.getByRole("button", { name: "Got it" }).click({ timeout: 15_000 }).catch(() => {});
  await expect(popup).toBeHidden();
  const card = page.locator("div.rounded-lg", { has: page.getByText(/Content Production \(by/) }).last();
  await expect(card).toBeVisible({ timeout: 45_000 });
  return card;
}

test("the chart tooltip names the week's top post and a segment opens just its posts", async ({ page }) => {
  test.setTimeout(120_000);
  const stamp = Date.now();
  const { sql, accountId } = await seed(stamp);
  try {
    const card = await openCard(page, accountId);
    await card.getByRole("radio", { name: "Stacked" }).click();
    await card.getByRole("button", { name: "Views", exact: true }).click();
    const bars = card.locator(".recharts-bar-rectangle path");
    await expect(bars.first()).toBeVisible();

    // Every bar is one of our weeks; each one's tooltip names its top post.
    const n = await bars.count();
    expect(n).toBeGreaterThanOrEqual(3);
    let sawEstimate = false;
    for (let k = 0; k < n; k++) {
      await bars.nth(k).hover();
      const top = page.getByTestId("chart-top-post");
      await expect(top).toBeVisible();
      await expect(top).toContainText(new RegExp(`E2E top \\d+ ${stamp} second line`));
      await expect(top).not.toContainText("E2E quiet");
      await expect(top).toContainText(`@e2e_top_${stamp}`);
      if ((await top.textContent())?.includes("estimated from likes")) {
        await expect(top).toContainText(/~50,010 views/);
        sawEstimate = true;
      }
    }
    expect(sawEstimate).toBe(true);

    // Pointing at a segment says the click is about that series.
    await bars.last().hover();
    await expect(page.getByText(/Click to see the TikTok posts/)).toBeVisible();
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT, fullPage: true });

    await bars.last().click();
    await expect(page).toHaveURL(/\/starter-story\/content\?.*platform=tiktok.*startDate=/, { timeout: 15_000 });
  } finally {
    await sql`DELETE FROM production_items WHERE title LIKE ${`E2E % ${stamp}%`}`;
    await sql`DELETE FROM accounts WHERE handle = ${`e2e_top_${stamp}`}`;
    await sql.end();
  }
});

test("a Per-platform tile opens that tile's posts for the week", async ({ page }) => {
  test.setTimeout(120_000);
  const stamp = Date.now();
  const { sql, accountId } = await seed(stamp);
  try {
    const card = await openCard(page, accountId);
    await card.getByRole("radio", { name: /Per / }).click();
    const tile = card.getByTestId("chart-tile").filter({ hasText: "TikTok" });
    await expect(tile).toBeVisible();
    const plot = tile.locator(".recharts-surface");
    await plot.scrollIntoViewIfNeeded();
    const box = (await plot.boundingBox())!;
    // The right-hand end of the plot is the newest week, which has posts.
    await page.mouse.move(box.x + box.width - 12, box.y + box.height / 2);
    await expect(page.getByText("Click to see these posts")).toBeVisible();
    await page.mouse.click(box.x + box.width - 12, box.y + box.height / 2);
    await expect(page).toHaveURL(/\/starter-story\/content\?.*platform=tiktok.*startDate=/, { timeout: 15_000 });
  } finally {
    await sql`DELETE FROM production_items WHERE title LIKE ${`E2E % ${stamp}%`}`;
    await sql`DELETE FROM accounts WHERE handle = ${`e2e_top_${stamp}`}`;
    await sql.end();
  }
});
