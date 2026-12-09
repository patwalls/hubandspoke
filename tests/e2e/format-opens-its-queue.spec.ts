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
    await expect(page.getByTestId("edit-format-guided")).toBeVisible({ timeout: 15000 });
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

// M2 + M3: a non-clip format whose view-goal ideas wait in Triggered links
// there, filtered to it, with the count the Queue shows; one with no waiting
// ideas shows no link.
test("a non-clip format's page links Triggered with its waiting count", async ({ page }) => {
  test.setTimeout(150_000);
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  const stamp = Date.now();
  const name = `E2E Triggered Hop ${stamp}`;
  try {
    const [fmt] = await sql`
      INSERT INTO formats (name, brand, instructions, is_clippable_format) VALUES (${name}, 'starter-story', 'plain', false) RETURNING id`;
    for (const t of ["one", "two"]) {
      await sql`
        INSERT INTO production_items (title, brand, format, status, source_type, post_type)
        VALUES (${`E2E triggered idea ${t} ${stamp}`}, 'starter-story', ${name}, 'Idea', 'repurposed', 'instagram_post')`;
    }

    await page.goto(`/starter-story/formats/${fmt.id}`);
    await dismissWhatsNew(page);
    const link = page.getByTestId("format-queue-link-triggered");
    await expect(link).toHaveText(/Triggered · 2 waiting/, { timeout: 15000 });
    await expect(page.getByTestId("format-queue-tab-link")).toHaveCount(0);
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT.replace(/\.png$/, "-triggered.png") });

    await link.click();
    await expect(page).toHaveURL(/\/starter-story\/queue\/triggered\?format=/);
    // Rows inserted by SQL skip the app's cache clear, and the queue report
    // is cached 60 s: give it one reload past the cache.
    const one = page.getByText(`E2E triggered idea one ${stamp}`);
    if (!(await one.isVisible({ timeout: 8000 }).catch(() => false))) {
      await page.waitForTimeout(61_000);
      await page.reload();
    }
    await expect(one).toBeVisible({ timeout: 20000 });
    await expect(page.getByText(`E2E triggered idea two ${stamp}`)).toBeVisible();
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT.replace(/\.png$/, "-triggered-queue.png") });
  } finally {
    await sql`DELETE FROM production_items WHERE format = ${name}`;
    await sql`DELETE FROM formats WHERE name = ${name}`;
    await sql.end();
  }
});
