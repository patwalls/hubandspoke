import { test, expect } from "@playwright/test";
import postgres from "postgres";
import type { Page } from "@playwright/test";

async function dismissWhatsNew(page: Page) {
  await page.waitForLoadState("networkidle");
  const popup = page.getByRole("dialog", { name: "What's new" });
  if (await popup.isVisible()) {
    await popup.getByRole("button", { name: "Got it" }).click();
    await expect(popup).toBeHidden();
  }
}

// A clip format's page links to the format's own Queue tab beside
// "← Formats" (people tuning a format hop to its ideas and back); a format
// with no tab of its own shows no link.
test("a clip format's page opens its Queue tab", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  try {
    const stamp = Date.now();
    const clipName = `E2E Queue Hop ${stamp}`;
    const [clip] = await sql`
      INSERT INTO formats (name, brand, instructions, is_clippable_format) VALUES (${clipName}, 'starter-story', 'plain', true) RETURNING id`;
    const [plain] = await sql`
      INSERT INTO formats (name, brand, instructions, is_clippable_format) VALUES (${`E2E No Tab ${stamp}`}, 'starter-story', 'plain', false) RETURNING id`;

    await page.goto(`/starter-story/formats/${plain.id}`);
    await dismissWhatsNew(page);
    await expect(page.getByRole("link", { name: "← Formats" })).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId("format-queue-tab-link")).toHaveCount(0);

    await page.goto(`/starter-story/formats/${clip.id}`);
    await dismissWhatsNew(page);
    const link = page.getByTestId("format-queue-tab-link");
    await expect(link).toBeVisible({ timeout: 15000 });
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT });

    await link.click();
    await expect(page).toHaveURL(new RegExp(`/starter-story/queue/e2e-queue-hop-${stamp}$`));
    // The Queue lands on this format's own tab, selected.
    const tab = page.getByRole("button", { name: new RegExp(`^${clipName}`) });
    await expect(tab).toBeVisible({ timeout: 15000 });
    await expect(tab).toHaveClass(/font-medium/);
  } finally {
    await sql.end();
  }
});
