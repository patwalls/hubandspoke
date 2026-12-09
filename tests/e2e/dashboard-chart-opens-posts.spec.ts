import { test, expect } from "@playwright/test";
import postgres from "postgres";

/**
 * A dashboard chart answers "what was that?": clicking a period (a bar on
 * Stacked, a point on Lines) opens the posts behind it — the same list the
 * table's Total cell for that period links to.
 */
test("clicking a period on the dashboard chart opens that period's posts", async ({ page }) => {
  test.setTimeout(90_000);
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  const stamp = Date.now();
  try {
    const [account] = await sql<{ id: string }[]>`
      INSERT INTO accounts (brand_id, platform, handle)
      SELECT id, 'tiktok', ${`e2e_chart_${stamp}`} FROM brands WHERE slug = 'starter-story'
      RETURNING id`;
    for (const days of [3, 10, 17, 24, 31]) {
      await sql`
        INSERT INTO production_items (title, brand, account_id, post_type, status, views, published_at, published_date)
        VALUES (${`E2E chart post ${days} ${stamp}`}, 'starter-story', ${account.id}, 'tiktok', 'Published',
                ${1000 + days * 50}, now() - make_interval(days => ${days}),
                (now() - make_interval(days => ${days}))::date)`;
    }

    // Only our account on the chart, so whichever week is clicked holds our posts.
    await page.goto(`/starter-story?viewType=weekly&accountId=${account.id}`);
    const popup = page.getByRole("dialog", { name: "What's new" });
    await popup.getByRole("button", { name: "Got it" }).click({ timeout: 15_000 }).catch(() => {});
    await expect(popup).toBeHidden();

    const card = page
      .locator("div.rounded-lg", { has: page.getByText(/Content Production \(by/) })
      .last();
    await expect(card).toBeVisible({ timeout: 45_000 });
    await card.getByRole("radio", { name: "Stacked" }).click();
    const bar = card.locator(".recharts-bar-rectangle path").last();
    await expect(bar).toBeVisible();

    // Above the stack (not on a segment, which opens just that series:
    // dashboard-chart-names-posts.spec.ts), a click is the whole period.
    await bar.scrollIntoViewIfNeeded();
    const box = (await bar.boundingBox())!;
    const plot = (await card.locator(".recharts-cartesian-grid").boundingBox())!;
    const x = box.x + box.width / 2;
    const y = plot.y + 4;
    await page.mouse.move(x, y);
    await expect(page.getByText("Click to see these posts")).toBeVisible();
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT, fullPage: true });

    await page.mouse.click(x, y);
    await expect(page).toHaveURL(/\/starter-story\/content\?.*startDate=\d{4}-\d{2}-\d{2}.*endDate=/, {
      timeout: 15_000,
    });
    await expect(page.getByText(/E2E chart post \d+ /).first()).toBeVisible({ timeout: 30_000 });
  } finally {
    await sql`DELETE FROM production_items WHERE title LIKE ${`E2E chart post % ${stamp}`}`;
    await sql`DELETE FROM accounts WHERE handle = ${`e2e_chart_${stamp}`}`;
    await sql.end();
  }
});
