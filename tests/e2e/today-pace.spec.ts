import { test, expect } from "@playwright/test";
import postgres from "postgres";

// day-so-far M1: the Production tile says "Today N · usual by now M" — posts
// since midnight vs the middle of the same weekday's last 4 weeks up to now.
// Hovering it says which days it compared with and splits today vs usual by
// platform (M2).
test("Production tile says today so far against a usual day by now", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  const stamp = Date.now();
  const tag = `E2E today pace ${stamp}`;
  try {
    // 2 today; 3, 3, 1, 5 on the same weekday 1–4 weeks back (median 3).
    // A few minutes before now, so they sit after that day's midnight.
    const offsets: Array<[number, number]> = [
      [0, 2], [0, 3],
      [7, 2], [7, 3], [7, 4],
      [14, 2], [14, 3], [14, 4],
      [21, 2],
      [28, 2], [28, 3], [28, 4], [28, 5], [28, 6],
    ];
    // Today's two are a Short and a Reel; every past day is all Shorts.
    for (const [days, minutes] of offsets) {
      const postType = days === 0 && minutes === 3 ? "instagram_reel" : "youtube_shorts";
      await sql`
        INSERT INTO production_items (title, brand, post_type, status, published_date, published_at)
        VALUES (${tag}, 'starter-story', ${postType}, 'Published',
                (now() - make_interval(days => ${days}, mins => ${minutes}))::date,
                now() - make_interval(days => ${days}, mins => ${minutes}))`;
    }

    await page.goto("/starter-story");
    const popup = page.getByRole("dialog", { name: "What's new" });
    await popup.getByRole("button", { name: "Got it" }).click({ timeout: 5_000 }).catch(() => {});

    const line = page.getByTestId("today-pace-line");
    await expect(line).toHaveText(/^Today \d+ · usual by now \d+$/, { timeout: 15_000 });
    // Exact when this run's rows are the only ones (the throwaway e2e DB).
    const text = (await line.textContent()) ?? "";
    const [, today, usual] = text.match(/Today (\d+) · usual by now (\d+)/) ?? [];
    expect(Number(today)).toBeGreaterThanOrEqual(2);
    expect(Number(usual)).toBeGreaterThanOrEqual(3);

    // It lives inside the Production tile, not as a panel of its own.
    await expect(
      page.locator("div.rounded-lg", { hasText: "Production This Week" }).getByTestId("today-pace-line"),
    ).toBeVisible();

    await line.hover();
    const table = page.getByTestId("today-pace-platforms");
    await expect(table).toBeVisible();
    await expect(table.getByRole("row", { name: /YT Shorts/ })).toBeVisible();
    await expect(table.getByRole("row", { name: /IG Reel/ })).toBeVisible();
    await expect(page.getByText(/against the middle of the last \d+ \w+days/)).toBeVisible();

    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT, fullPage: true });
  } finally {
    await sql`DELETE FROM production_items WHERE title = ${tag}`;
    await sql.end();
  }
});
