import { test, expect } from "@playwright/test";
import postgres from "postgres";

// queue-tabs-from-anywhere M2: typing part of a Queue tab's name in search
// (⌘K) offers "Queue › <tab>", one Enter away, so a curator reaches
// Cross-post or a clip format's tab without loading the All tab first.
test("Search offers the brand's Queue tabs by name", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  // Own prefix + random tail: runs in parallel with queue-tab-menu.spec.ts.
  const name = `E2E Queue Search ${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const [format] = await sql`
    INSERT INTO formats (name, brand, instructions, is_clippable_format)
    VALUES (${name}, 'starter-story', 'plain', true) RETURNING id`;
  try {
    const marks: string[] = [];
    page.on("request", (req) => {
      if (!req.url().endsWith("/api/usage") || req.method() !== "POST") return;
      const mark = (req.postDataJSON() as { mark?: string } | null)?.mark;
      if (mark) marks.push(mark);
    });

    await page.goto("/starter-story/production");
    await page.waitForLoadState("networkidle");
    const popup = page.getByRole("dialog", { name: "What's new" });
    await popup.getByRole("button", { name: "Got it" }).click({ timeout: 5_000 }).catch(() => {});
    await expect(popup).toBeHidden();

    await page.getByRole("button", { name: "Open search (⌘K)" }).click();
    const dialog = page.getByRole("dialog");
    const input = dialog.getByPlaceholder("Search content, formats, or jump to a page…");
    await expect(input).toBeVisible({ timeout: 15_000 });

    // "queue" lists every tab but All, the new clip format among them.
    await input.fill("queue");
    const rows = dialog.getByTestId("search-queue-tab");
    await expect(rows.filter({ hasText: "Queue › Cross-post" })).toBeVisible({ timeout: 15_000 });
    await expect(rows.filter({ hasText: `Queue › ${name}` })).toBeVisible();
    await expect(rows.filter({ hasText: "Queue › All" })).toHaveCount(0);

    // Part of a name narrows it to that tab.
    await input.fill("cross");
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText("Queue › Cross-post");
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT, fullPage: true });

    await input.press("Enter");
    await expect(page).toHaveURL(/\/starter-story\/queue\/cross-post$/, { timeout: 15_000 });
    await expect.poll(() => marks).toContain("search:queue-tab");
  } finally {
    await sql`DELETE FROM formats WHERE id = ${format.id}`;
    await sql.end();
  }
});
