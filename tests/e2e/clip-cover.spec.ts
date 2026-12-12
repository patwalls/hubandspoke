import { test, expect, type Page } from "@playwright/test";
import { createDefaultDoc } from "../../src/lib/clip-editor/doc";

// clip-cover M1: the clip editor's timeline toolbar has "Set cover" — it
// saves the frame at the playhead as the reel's cover (doc.cover, on the
// source timeline), shows "Cover 0:0x.x" with a remove ×, and the export
// writes that frame as the post's cover picture (worker; unit-tested in
// src/lib/clip-editor/cover.test.ts). Session served from the test (no
// transcript/S3 in e2e); the page and editor are real.

test.use({ viewport: { width: 1600, height: 1000 } });

const IDEA_ID = "00000000-0000-4000-8000-00000000c0e1";
const AI_TITLE = "This $500 Hike Started a Fossil Business";

async function openEditor(page: Page) {
  const res = await page.request.post("/api/production-items", {
    data: { title: `E2E clip cover ${Date.now()}`, platform: ["instagram"], postType: "instagram_reel", publishedDate: new Date().toISOString().slice(0, 10), brand: "starter-story" },
  });
  expect(res.ok(), await res.text()).toBeTruthy();
  const id = (await res.json()).id as string;
  const saved: unknown[] = [];
  await page.route(/\/api\/production-items\/[^/]+\/clip-render-status$/, (route) =>
    route.fulfill({
      json: {
        render: { id: "r1", clipEditId: "e1", productionItemId: id, state: "done", progress: 100, error: null, durationSec: 16, renderSeconds: 20, createdAt: new Date().toISOString(), finishedAt: new Date().toISOString() },
        clipIdeaId: IDEA_ID,
        canEdit: true,
      },
    }),
  );
  await page.route(/\/api\/clip-ideas\/[^/]+\/editor$/, (route) => {
    if (route.request().method() !== "GET") {
      saved.push(route.request().postDataJSON());
      return route.fulfill({ json: { revision: 3 + saved.length } });
    }
    return route.fulfill({
      json: {
        clipIdea: { id: IDEA_ID, status: "accepted", hook: "A long narrator hook about the hike", angle: "", rationale: "", startSec: 10, endSec: 26, targetFormat: null, acceptedProductionItemId: id, onScreenTitle: AI_TITLE, titleOptions: ["Fossils Pay Better Than You Think", "Why He Digs for Dinosaurs", "A $500 Hike, a Fossil Business"] },
        brand: "starter-story",
        formatLook: null,
        edit: { id: "e1", revision: 2, doc: createDefaultDoc({ startSec: 10, endSec: 26, hook: AI_TITLE }) },
        imageUrls: {},
        mediaUrls: {},
        source: { productionItemId: "00000000-0000-4000-8000-0000000000c1", title: "E2E pillar", videoUrl: "/e2e-no-video.mp4", durationSec: 60 },
        words: Array.from({ length: 40 }, (_, i) => ({ index: i, text: "word", startSec: 10 + i * 0.4, endSec: 10 + i * 0.4 + 0.35 })),
        speakers: null,
        wordsSynthetic: false,
        latestRender: null,
        post: null,
      },
    });
  });
  await page.goto(`/starter-story/content/${id}`);
  await page.waitForLoadState("networkidle");
  const popup = page.getByRole("dialog", { name: "What's new" });
  if (await popup.isVisible()) {
    await popup.getByRole("button", { name: "Got it" }).click();
    await expect(popup).toBeHidden();
  }
  await page.getByRole("button", { name: "Edit clip", exact: true }).click();
  return { saved };
}

test("Set cover saves the frame at the playhead and can be removed", async ({ page }) => {
  const { saved } = await openEditor(page);
  const setCover = page.getByRole("button", { name: "Set cover" });
  await expect(setCover).toBeVisible();
  if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT.replace(".png", "-before.png") });

  await setCover.click();
  await expect(page.getByRole("button", { name: /^Cover \d:\d\d\.\d$/ })).toBeVisible();
  await expect.poll(() => saved.some((b) => JSON.stringify(b).includes('"cover":{"sectionId"')), { timeout: 10_000 }).toBe(true);
  if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT });

  await page.getByRole("button", { name: "Remove the cover" }).click();
  await expect(page.getByRole("button", { name: "Set cover" })).toBeVisible();
});
