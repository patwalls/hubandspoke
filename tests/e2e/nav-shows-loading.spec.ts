import { test, expect } from "@playwright/test";
import postgres from "postgres";

// A nav tab whose page is slow to load (the Queue's All tab waits on the
// production report) used to give no sign the click took: the old page sat
// there until the new one arrived. The tab now shows a thin pulsing bar while
// its page loads, and each tab navigation records how long it took
// (nav:wait:<bucket>).

test("a nav tab shows it is loading while its page is on the way", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  try {
    const popup = page.getByRole("dialog", { name: "What's new" });
    await page.addLocatorHandler(popup, async () => {
      await popup.getByRole("button", { name: "Got it" }).click();
    });
    await page.goto("/starter-story");
    const queue = page.getByRole("link", { name: "Queue", exact: true });
    await expect(queue).toBeVisible({ timeout: 15_000 });
    const bar = queue.getByTestId("nav-link-pending");
    await expect(bar).not.toHaveAttribute("data-pending", "true");

    // From here the Queue page is slow, like an uncached production report.
    await page.route("**/starter-story/queue**", async (route) => {
      if (route.request().headers()["rsc"]) await new Promise((r) => setTimeout(r, 2_500));
      await route.continue();
    });
    const since = new Date();
    await queue.click();
    await expect(bar).toHaveAttribute("data-pending", "true");
    // It fades in after 200 ms, then pulses (opacity 0.5..1).
    await expect
      .poll(() => bar.evaluate((el) => Number(getComputedStyle(el).opacity)), { timeout: 2_000 })
      .toBeGreaterThan(0.4);
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT });

    await expect(page).toHaveURL(/\/starter-story\/queue$/, { timeout: 15_000 });
    await expect(bar).not.toHaveAttribute("data-pending", "true");

    // The wait was recorded, in a slow bucket (2.5 s delay + server time).
    await expect
      .poll(
        async () =>
          (
            await sql`SELECT screen FROM usage_events WHERE screen LIKE 'nav:wait:%' AND created_at >= ${since}`
          ).some((r) => r.screen === "nav:wait:1-3s" || r.screen === "nav:wait:3s-plus"),
        { timeout: 10_000 },
      )
      .toBe(true);
  } finally {
    await sql.end();
  }
});
