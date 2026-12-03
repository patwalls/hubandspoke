import { test, expect } from "@playwright/test";
import postgres from "postgres";
import { applyLook, createDefaultDoc, createTextElement, lookFromDoc } from "../../src/lib/clip-editor/doc";
import { startInTitleSlot } from "../../src/lib/clip-editor/hook-rewrites";

// hooks-learn M4: on a format whose look carries its own title slot, a new
// clip opens with the idea's short title IN that slot and the long hook
// hidden — where the editors put it by hand on every clip. The e2e DB has no
// archived video (and no S3), so the idea is seeded and the editor session is
// served from the test, its doc built by the real applyLook + startInTitleSlot.

test.use({ viewport: { width: 1600, height: 1000 } });
test.setTimeout(120_000);

const TITLE = "What it costs to sell a dinosaur";
const HOOK = "Most people think fossils are priceless, but one dealer's ledger says otherwise";
const said = "so a full t rex skeleton sells for about four million and the dig alone costs us half a million".split(" ");
const words = said.map((text, i) => ({ index: i, text, startSec: 10 + i * 0.5, endSec: 10 + i * 0.5 + 0.45 }));

test("a new clip starts with its title in the format's title slot, hook hidden", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  try {
    const stamp = Date.now();
    const editorUserId = (await (await page.request.get("/api/auth/session")).json())?.user?.id;
    const pillar = await page.request.post("/api/production-items", {
      data: { title: `E2E pillar ${stamp}`, platform: ["youtube_long"], postType: "youtube_long", publishedDate: "2026-10-20", brand: "starter-story", editorUserId },
    });
    expect(pillar.ok(), await pillar.text()).toBeTruthy();
    const pillarId = (await pillar.json()).id as string;
    const title = `E2E title slot ${stamp}`;
    const item = await page.request.post("/api/production-items", {
      data: { title, platform: ["tiktok"], postType: "tiktok", publishedDate: "2026-10-20", brand: "starter-story", editorUserId },
    });
    expect(item.ok(), await item.text()).toBeTruthy();
    const [idea] = await sql`
      INSERT INTO clip_ideas (source_production_item_id, batch_id, start_sec, end_sec, hook, on_screen_title, angle, rationale, generated_by, target_format)
      VALUES (${pillarId}, gen_random_uuid(), 10, 20, ${HOOK}, ${TITLE}, 'e2e', 'e2e', 'e2e', 'Repackage Section w/ Hook')
      RETURNING id`;
    await sql`
      UPDATE production_items SET status = 'Idea', source_clip_idea_id = ${idea.id}, pillar_content_item_id = ${pillarId},
        format = 'Repackage Section w/ Hook'
      WHERE id = ${(await item.json()).id}`;

    // The format's look: hook box + its own whole-clip "Title" slot.
    const base = createDefaultDoc({ startSec: 0, endSec: 30, hook: "Your hook goes here" });
    const slot = createTextElement({ kind: "title", canvas: base.canvas, sectionId: null });
    const look = lookFromDoc({ ...base, layers: [...base.layers, { ...slot, text: "Your title 50 Char" }] });
    const doc = startInTitleSlot(applyLook(createDefaultDoc({ startSec: 10, endSec: 20, hook: TITLE }), look), TITLE);

    await page.route(/\/api\/feature-flags$/, async (route) => {
      const json = await (await route.fetch()).json();
      await route.fulfill({ json: { ...json, flags: { ...json.flags, clipEditor: true } } });
    });
    await page.route(/\/api\/clip-ideas\/[^/]+\/editor$/, async (route) => {
      if (route.request().method() !== "GET") return route.fulfill({ json: { revision: 2 } });
      await route.fulfill({
        json: {
          clipIdea: { id: idea.id, status: "suggested", hook: HOOK, angle: "", rationale: "", startSec: 10, endSec: 20, targetFormat: "Repackage Section w/ Hook", acceptedProductionItemId: null },
          brand: "starter-story",
          formatLook: look,
          edit: { id: null, revision: 0, doc },
          imageUrls: {},
          mediaUrls: {},
          source: { productionItemId: pillarId, title: "E2E pillar", videoUrl: "/e2e-no-video.mp4", durationSec: 60 },
          words,
          carriedFixes: [],
          offeredFixes: null,
          speakers: null,
          wordsSynthetic: false,
          latestRender: null,
          post: null,
        },
      });
    });

    const flagsLoaded = page.waitForResponse(/\/api\/feature-flags$/);
    await page.goto("/starter-story/queue");
    await flagsLoaded;
    await page.getByRole("dialog", { name: "What's new" }).getByRole("button", { name: "Got it" }).click({ timeout: 15_000 }).catch(() => {});
    const row = page.getByRole("button", { name: title });
    await expect(row).toBeVisible({ timeout: 30_000 });
    await row.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText("Editor beta")).toBeVisible({ timeout: 20_000 });
    // The title is on the canvas in the slot; the placeholder never shows.
    await expect(dialog.getByText(TITLE).first()).toBeVisible();
    await expect(dialog.getByText("Your title 50 Char")).toHaveCount(0);
    await page.waitForTimeout(500);
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT });
  } finally {
    await sql.end();
  }
});
