import { test, expect } from "@playwright/test";

/**
 * The Content Production card on the dashboard swaps its table for charts
 * (Lines / Per <group> / Stacked). Golden path on the cross-brand /all view:
 * each view renders a chart, and the pick survives a reload.
 */
test("content production card switches between table and chart views", async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto("/all");
  const card = page
    .locator("div.rounded-lg", { has: page.getByText(/Content Production \(by/) })
    .last();
  await expect(card).toBeVisible({ timeout: 45_000 });
  const view = (name: string | RegExp) => card.getByRole("radio", { name });

  await view("Lines").click();
  // The series' own line (the dotted comparison line is drawn under it).
  await expect(card.locator(".recharts-line:not(.compare-line)").first()).toBeVisible();
  await expect(card.locator("table")).toHaveCount(0);

  await view(/^Per /).click();
  await expect(card.locator(".recharts-surface").nth(1)).toBeVisible();

  await view("Stacked").click();
  await expect(card.locator(".recharts-bar-rectangle").first()).toBeVisible();

  // Views per post is an average — stacking is off and Lines stands in.
  await card.getByRole("button", { name: "Views Per Post" }).click();
  await expect(view("Stacked")).toBeDisabled();
  await expect(view("Lines")).toHaveAttribute("aria-checked", "true");

  await page.reload();
  await expect(view("Stacked")).toHaveAttribute("aria-checked", "true", { timeout: 45_000 });

  await view("Table").click();
  await expect(card.locator("table")).toBeVisible();
});

/**
 * Wide ranges on /all are the ones that used to blow the web dyno's memory
 * (the report shipped every item). Year to date must load, and a filter
 * change must say it's updating rather than sit silent on stale data.
 */
test("year to date on /all loads and shows an updating state on filter change", async ({ page }) => {
  test.setTimeout(90_000);
  const jan1 = `${new Date().getFullYear()}-01-01`;
  await page.goto(`/all?startDate=${jan1}&viewType=monthly`);
  const card = page
    .locator("div.rounded-lg", { has: page.getByText(/Content Production \(by/) })
    .last();
  await expect(card).toBeVisible({ timeout: 45_000 });
  await expect(page.getByText("Failed to load dashboard data")).toHaveCount(0);

  await page.route("**/api/reports/content**", async (route) => {
    await new Promise((r) => setTimeout(r, 1000));
    await route.continue();
  });
  await page.getByRole("button", { name: /Monthly/ }).first().click();
  await page.getByText("Weekly", { exact: true }).click();
  await expect(page.getByText("Updating report…")).toBeVisible();
  await expect(page.getByText("Updating report…")).toHaveCount(0, { timeout: 45_000 });
  await expect(page.getByText("Failed to load dashboard data")).toHaveCount(0);
});

/** The charts carry the table's Total row: an "All brands" chip that plots
 *  a total line on Lines, and a leading combined tile on Per brand. */
test("charts show an all-brands total", async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto("/all?groupBy=brand");
  const card = page
    .locator("div.rounded-lg", { has: page.getByText(/Content Production \(by/) })
    .last();
  await expect(card).toBeVisible({ timeout: 45_000 });
  await card.getByRole("radio", { name: "Lines" }).click();
  const chip = card.getByRole("button", { name: /^All brands/ });
  await expect(chip).toHaveAttribute("aria-pressed", "false");
  const lines = await card.locator(".recharts-line").count();
  await chip.click();
  await expect(chip).toHaveAttribute("aria-pressed", "true");
  await expect(card.locator(".recharts-line")).not.toHaveCount(lines);

  await card.getByRole("radio", { name: /^Per / }).click();
  await expect(card.getByText("All brands", { exact: true })).toBeVisible();
});

/**
 * Compare to: the dashboard measures itself against the previous period by
 * default. The card's headline names both date ranges, every chart view
 * draws the comparison dotted, and the Compare to pill changes or drops it.
 */
test("charts compare with the previous period, and Compare to changes it", async ({ page }) => {
  test.setTimeout(90_000);
  await page.addInitScript(() => localStorage.setItem("hs:period-table-view", "multiples"));
  const compareRequests: URL[] = [];
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (u.pathname === "/api/reports/content" && u.searchParams.get("tiles") === "0") compareRequests.push(u);
  });
  await page.goto("/starter-story?startDate=2026-09-04&endDate=2026-12-03");
  await page
    .getByRole("dialog", { name: "What's new" })
    .getByRole("button", { name: "Got it" })
    .click({ timeout: 5_000 })
    .catch(() => {});
  const card = page
    .locator("div.rounded-lg", { has: page.getByText(/Content Production \(by/) })
    .last();
  await expect(card).toBeVisible({ timeout: 45_000 });

  // 13 Sunday weeks from Sep 6, the last cut at Dec 3 → the 13 weeks before, cut at Sep 3.
  const summary = card.getByTestId("compare-summary");
  await expect(summary.getByTestId("compare-range")).toHaveText("Jun 7 – Sep 3, 2026", { timeout: 45_000 });
  await expect(summary).toContainText("previous 13 weeks");
  expect(compareRequests.at(-1)?.searchParams.get("startDate")).toBe("2026-06-07");
  expect(compareRequests.at(-1)?.searchParams.get("endDate")).toBe("2026-09-03");

  // Dotted comparison line in every chart view; dated axis on the tiles.
  // Counted, not "visible": on a quiet comparison range the line is flat on the axis.
  await expect(card.locator(".compare-line")).not.toHaveCount(0);
  await expect(card.getByTestId("chart-tile").first()).toContainText("Sep 6, 2026");
  await card.getByRole("radio", { name: "Stacked" }).click();
  await expect(card.locator(".compare-line")).toHaveCount(1);
  await card.getByRole("radio", { name: /^Per / }).click();

  // Same period last year: 52 weeks back, so the weekdays line up.
  const pill = page.getByRole("button", { name: /Compare to/ });
  await pill.click();
  await page.getByRole("menuitemradio", { name: /Same period last year/ }).click();
  await expect(page).toHaveURL(/compare=year/);
  await expect(summary.getByTestId("compare-range")).toHaveText("Sep 7 – Dec 4, 2025", { timeout: 45_000 });

  // Off: no dotted lines, no change badges, and the headline says so.
  await pill.click();
  await page.getByRole("menuitemradio", { name: "No comparison" }).click();
  await expect(page).toHaveURL(/compare=off/);
  await expect(card.locator(".compare-line")).toHaveCount(0);
  await expect(summary.getByTestId("compare-range")).toHaveCount(0);
  await expect(card.locator("[data-delta]")).toHaveCount(0);
});
