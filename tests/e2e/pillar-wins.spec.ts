import { test, expect } from "@playwright/test";
import postgres from "postgres";

// clips-win-by-video M1: in the clip queue, a long video whose published clips
// beat the brand's usual clip wears a quiet "clips N× usual" chip beside its
// ideas still waiting to be cut; other videos' rows wear nothing.
// M2: the Videos filter "From winning videos" keeps only those rows.
// M3: the winning video's Clip ideas tab says so in one line, with ideas left.
test.setTimeout(150_000);

test("the clip queue marks the video whose clips win", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  const tag = `E2E PillarWin ${Date.now()}`;
  const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
  try {
    const pillar = async (name: string) =>
      (await sql`INSERT INTO production_items (title, brand, status, published_date, media_s3_key)
        VALUES (${`${tag} ${name} video`}, 'starter-story', 'Published', ${day(20)}, 'e2e/none.mp4') RETURNING id`)[0].id as string;
    const hot = await pillar("Hot");
    const usual = await pillar("Usual");
    // The Clip ideas tab needs a transcript; one batch per video so the tab lists every idea.
    for (const id of [hot, usual]) {
      await sql`INSERT INTO transcripts (production_item_id, full_text, segments)
        VALUES (${id}, 'e2e', ${sql.json([{ startSec: 0, endSec: 60, text: "e2e" }])})`;
    }
    const batch: Record<string, string> = { [hot]: crypto.randomUUID(), [usual]: crypto.randomUUID() };
    const idea = async (src: string, status = "suggested") =>
      (await sql`INSERT INTO clip_ideas (source_production_item_id, batch_id, start_sec, end_sec, hook, angle, rationale, generated_by, target_format, status)
        VALUES (${src}, ${batch[src]}, 10, 50, ${`${tag} hook`}, 'e2e', 'e2e', 'e2e', ${`${tag} Clip`}, ${status}) RETURNING id`)[0].id as string;
    // Published clips: ten from the usual video at 100 views, three from the hot one at 2,000.
    for (const [src, views, n] of [[usual, 100, 10], [hot, 2000, 3]] as const) {
      for (let i = 0; i < n; i++) {
        await sql`INSERT INTO production_items (title, brand, status, format, views, published_date, source_clip_idea_id, pillar_content_item_id)
          VALUES (${`${tag} clip`}, 'starter-story', 'Published', ${`${tag} Clip`}, ${views}, ${day(5 + i)}, ${await idea(src, "assigned")}, ${src})`;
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

    // M2: "From winning videos" keeps the hot video's row and drops the usual one.
    await page.getByRole("button", { name: /Videos/ }).click();
    await page.getByText("From winning videos", { exact: true }).click();
    await expect(page).toHaveURL(/videos=winning/);
    await expect(hotRow).toBeVisible();
    await expect(page.locator("tr", { hasText: `${tag} Usual row` })).toHaveCount(0);
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT.replace(/\.png$/, "-filter.png"), fullPage: false });

    // The chip opens that video's clips, best first.
    await hotRow.getByTestId("pillar-win").click();
    await expect(page).toHaveURL(new RegExp(`/starter-story/content/${hot}\\?tab=derivatives`));

    // M3: the video's Clip ideas tab: one line, with the idea still left.
    await page.goto(`/starter-story/content/${hot}?tab=clip-ideas`);
    await expect(page.getByTestId("pillar-win-line")).toHaveText(
      "Clips from this video got 20× this brand's usual clip. 1 idea left to cut.",
      { timeout: 15000 },
    );
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT.replace(/\.png$/, "-ideas.png"), fullPage: false });
    await page.goto(`/starter-story/content/${usual}?tab=clip-ideas`);
    await expect(page.getByText(`${tag} hook`).first()).toBeVisible({ timeout: 45000 });
    await expect(page.getByTestId("pillar-win-line")).toHaveCount(0);
  } finally {
    await sql`DELETE FROM production_items WHERE title LIKE ${`${tag}%`}`;
    await sql`DELETE FROM clip_ideas WHERE hook = ${`${tag} hook`}`;
    await sql.end();
  }
});
