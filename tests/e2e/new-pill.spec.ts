import { test, expect } from "@playwright/test";
import postgres from "postgres";

// whats-new-in-place M1: nobody clicks the What's new pop-up's cards, so the
// control a card is about wears a quiet "New" pill where people work — once
// per page (not on every Review row), gone for good once it's used.

test.describe.configure({ timeout: 90_000 });

test("Quick review wears one New pill until it's used", async ({ page }) => {
  // The pill only shows in a card's first two weeks: pin the browser clock
  // a day after the Quick review card shipped so the spec doesn't age out.
  await page.clock.setFixedTime(new Date("2026-11-22T12:00:00Z"));
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  const tag = `E2E NewPill ${Date.now()}`;
  try {
    for (let i = 1; i <= 2; i++) {
      const res = await page.request.post("/api/production-items", {
        data: { title: `${tag} part ${i}`, platform: ["linkedin"], postType: "linkedin", publishedDate: "2026-11-22", brand: "starter-story" },
      });
      expect(res.ok(), await res.text()).toBeTruthy();
      await sql`UPDATE production_items SET status = 'Review', published_link = NULL WHERE id = ${(await res.json()).id}`;
    }
    const open = async () => {
      await page.goto(`/starter-story/production?q=${encodeURIComponent(tag)}`);
      const popup = page.getByRole("dialog", { name: "What's new" });
      await popup.getByRole("button", { name: "Got it" }).click({ timeout: 15_000 }).catch(() => {});
      await expect(page.locator("[data-production-row]")).toHaveCount(2, { timeout: 20_000 });
    };
    await open();

    const quick = page.getByTestId("quick-review");
    await expect(quick).toHaveCount(2);
    // One pill on the page, on a Quick review label, and the label's name is unchanged.
    const pill = page.getByTestId("new-pill");
    await expect(pill).toHaveCount(1);
    await expect(quick.first().getByTestId("new-pill")).toBeVisible();
    await expect(page.getByRole("button", { name: /^Quick review$/ })).toHaveCount(2);
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT, fullPage: true });

    // A reload in the same visit keeps it (no blinking away mid-visit).
    await open();
    await expect(page.getByTestId("new-pill")).toHaveCount(1);

    // Using it: the pill goes at once, and doesn't come back.
    await quick.first().click();
    await expect(page.getByTestId("production-peek-title")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("new-pill")).toHaveCount(0);
    await open();
    await expect(page.getByTestId("quick-review")).toHaveCount(2);
    await expect(page.getByTestId("new-pill")).toHaveCount(0);
  } finally {
    await sql.end();
  }
});
