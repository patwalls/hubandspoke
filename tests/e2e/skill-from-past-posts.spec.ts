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

// format-opens-its-queue M4: Build with AI → From past posts lists the
// brand's own best posts on the format's channel (its own posts first) before
// the AI writes from them. The write itself is an LLM call — not run here.
test("Build with AI offers the brand's past posts on the format's channel", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  const stamp = Date.now();
  const name = `E2E Past Posts ${stamp}`;
  try {
    const [account] = await sql`
      SELECT a.id FROM accounts a JOIN brands b ON b.id = a.brand_id
      WHERE b.slug = 'starter-story' AND a.deleted_at IS NULL ORDER BY a.created_at LIMIT 1`;
    const [acct] = await sql`SELECT platform FROM accounts WHERE id = ${account.id}`;
    const postType = acct.platform === "instagram" ? "instagram_reel" : acct.platform === "youtube" ? "youtube_shorts" : acct.platform;
    const [fmt] = await sql`
      INSERT INTO formats (name, brand, instructions, is_clippable_format, parent_format_id)
      VALUES (${name}, 'starter-story', '', false, NULL) RETURNING id`;
    await sql`INSERT INTO format_channels (format_id, account_id, post_type) VALUES (${fmt.id}, ${account.id}, ${postType})`;
    const posts = [
      { body: `E2E own post ${stamp}`, views: 5, format: name },
      { body: `E2E top post ${stamp}`, views: 99_000_000, format: null },
      { body: `E2E second post ${stamp}`, views: 98_000_000, format: null },
    ];
    for (const p of posts) {
      await sql`
        INSERT INTO production_items (title, content_body, brand, format, status, post_type, account_id, views, published_date)
        VALUES (${p.body}, ${p.body}, 'starter-story', ${p.format}, 'Published', ${postType}, ${account.id}, ${p.views}, '2026-11-01')`;
    }

    await page.goto(`/starter-story/formats/${fmt.id}`);
    await dismissWhatsNew(page);
    await page.getByTestId("format-skill-build").click();
    await page.getByTestId("format-skill-mode-posts").click();
    const list = page.getByTestId("format-skill-past-posts");
    await expect(list.getByText(`E2E own post ${stamp}`)).toBeVisible({ timeout: 15000 });
    await expect(list.getByText(`E2E top post ${stamp}`)).toBeVisible();
    // Own posts lead the list, tagged.
    await expect(list.locator("li").first()).toContainText(`E2E own post ${stamp}`);
    await expect(list.locator("li").first()).toContainText("this format");
    await expect(page.getByTestId("format-skill-write")).toBeEnabled();
    if (process.env.E2E_SHOT) await list.screenshot({ path: process.env.E2E_SHOT });
  } finally {
    await sql`DELETE FROM production_items WHERE title LIKE ${`E2E % post ${stamp}`}`;
    await sql`DELETE FROM formats WHERE name = ${name}`;
    await sql.end();
  }
});
