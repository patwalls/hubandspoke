import { test, expect } from "@playwright/test";
import postgres from "postgres";

// clips-win-by-video M1: in the clip queue, a long video whose published clips
// beat the brand's usual clip wears a quiet "clips N× usual" chip beside its
// ideas still waiting to be cut; other videos' rows wear nothing.
test.setTimeout(150_000);

test("the clip queue marks the video whose clips win", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  const tag = `E2E PillarWin ${Date.now()}`;
  const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
  try {
    const pillar = async (name: string) =>
      (await sql`INSERT INTO production_items (title, brand, status, published_date)
        VALUES (${`${tag} ${name} video`}, 'starter-story', 'Published', ${day(20)}) RETURNING id`)[0].id as string;
    const hot = await pillar("Hot");
    const usual = await pillar("Usual");
    const idea = async (src: string) =>
      (await sql`INSERT INTO clip_ideas (source_production_item_id, batch_id, start_sec, end_sec, hook, angle, rationale, generated_by, target_format)
        VALUES (${src}, gen_random_uuid(), 10, 50, ${`${tag} hook`}, 'e2e', 'e2e', 'e2e', ${`${tag} Clip`}) RETURNING id`)[0].id as string;
    // Published clips: ten from the usual video at 100 views, three from the hot one at 2,000.
    for (const [src, views, n] of [[usual, 100, 10], [hot, 2000, 3]] as const) {
      for (let i = 0; i < n; i++) {
        await sql`INSERT INTO production_items (title, brand, status, format, views, published_date, source_clip_idea_id, pillar_content_item_id)
          VALUES (${`${tag} clip`}, 'starter-story', 'Published', ${`${tag} Clip`}, ${views}, ${day(5 + i)}, ${await idea(src)}, ${src})`;
      }
    }
    // One idea still waiting to be cut from each video (its Queue row).
    for (const [src, name] of [[hot, "Hot"], [usual, "Usual"]] as const) {
      await sql`INSERT INTO production_items (title, brand, status, format, source_clip_idea_id, pillar_content_item_id)
        VALUES (${`${tag} ${name} row`}, 'starter-story', 'Idea', ${`${tag} Clip`}, ${await idea(src)}, ${src})`;
    }

    // The queue report is cached 60 s: give it one reload past the cache.
    const hotRow = page.locator("tr", { hasText: `${tag} Hot row` });
    await page.goto("/starter-story/queue");
    const popup = page.getByRole("dialog", { name: "What's new" });
    if (await popup.isVisible().catch(() => false)) {
      await popup.getByRole("button", { name: "Got it" }).click();
    }
    if (!(await hotRow.isVisible({ timeout: 8000 }).catch(() => false))) {
      await page.waitForTimeout(61_000);
      await page.reload();
    }
    const chip = hotRow.getByTestId("pillar-win");
    await expect(chip).toHaveText("clips 20× usual", { timeout: 15000 });
    await expect(chip).toHaveAttribute("title", /median of 2K views; this brand's clips usually get 100/);
    await expect(page.locator("tr", { hasText: `${tag} Usual row` }).getByTestId("pillar-win")).toHaveCount(0);
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT, fullPage: false });

    // The chip opens that video's clips, best first.
    await chip.click();
    await expect(page).toHaveURL(new RegExp(`/starter-story/content/${hot}\\?tab=derivatives`));
  } finally {
    await sql`DELETE FROM production_items WHERE title LIKE ${`${tag}%`}`;
    await sql`DELETE FROM clip_ideas WHERE hook = ${`${tag} hook`}`;
    await sql.end();
  }
});
