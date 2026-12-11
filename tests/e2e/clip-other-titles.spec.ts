import { test, expect, type Page } from "@playwright/test";
import { createDefaultDoc } from "../../src/lib/clip-editor/doc";

// titles-learn M3: a clip that opens with a short AI title shows "Other
// titles" in the editor's inspector — the AI title (on screen, checked) and
// 3 others; clicking one puts it on screen. An older idea with none stored
// asks for them (POST editor/titles). Session + titles endpoint are served
// from the test (no transcript/S3 in e2e); the page and editor are real.

test.use({ viewport: { width: 1600, height: 1000 } });

const IDEA_ID = "00000000-0000-4000-8000-00000000e17f";
const AI_TITLE = "The hike that started a fossil business";
const OTHERS = ["This $500 Hike Started a Fossil Business", "Fossils Pay Better Than You Think", "Why He Digs for Dinosaurs"];

async function openEditor(page: Page, stored: string[] | null) {
  const res = await page.request.post("/api/production-items", {
    data: { title: `E2E other titles ${Date.now()}`, platform: ["instagram"], postType: "instagram_reel", publishedDate: new Date().toISOString().slice(0, 10), brand: "starter-story" },
  });
  expect(res.ok(), await res.text()).toBeTruthy();
  const id = (await res.json()).id as string;
  let titlesAsked = 0;
  await page.route(/\/api\/production-items\/[^/]+\/clip-render-status$/, (route) =>
    route.fulfill({
      json: {
        render: { id: "r1", clipEditId: "e1", productionItemId: id, state: "done", progress: 100, error: null, durationSec: 16, renderSeconds: 20, createdAt: new Date().toISOString(), finishedAt: new Date().toISOString() },
        clipIdeaId: IDEA_ID,
        canEdit: true,
      },
    }),
  );
  await page.route(/\/api\/clip-ideas\/[^/]+\/editor\/titles$/, (route) => {
    titlesAsked++;
    return route.fulfill({ json: { titles: OTHERS } });
  });
  await page.route(/\/api\/clip-ideas\/[^/]+\/editor$/, (route) => {
    if (route.request().method() !== "GET") return route.fulfill({ json: { revision: 3 } });
    return route.fulfill({
      json: {
        clipIdea: { id: IDEA_ID, status: "accepted", hook: "A long narrator hook about the hike", angle: "", rationale: "", startSec: 10, endSec: 26, targetFormat: null, acceptedProductionItemId: id, onScreenTitle: AI_TITLE, titleOptions: stored },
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
  return { titlesAsked: () => titlesAsked };
}

test("Other titles lists the AI title and 3 others; a click puts one on screen", async ({ page }) => {
  const { titlesAsked } = await openEditor(page, OTHERS);
  const panel = page.getByTestId("other-titles");
  await expect(panel).toBeVisible();
  const options = panel.getByRole("button");
  await expect(options).toHaveCount(4);
  await expect(options.first()).toBeDisabled(); // on screen now
  if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT });

  await panel.getByRole("button", { name: OTHERS[0] }).click();
  await expect(page.locator("textarea[data-text-layer]").first()).toHaveValue(OTHERS[0]);
  await expect(panel.getByRole("button", { name: OTHERS[0] })).toBeDisabled();
  await expect(panel.getByRole("button", { name: AI_TITLE })).toBeEnabled();
  expect(titlesAsked()).toBe(0);
  if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT.replace(".png", "-picked.png") });
});

test("an older idea with no stored titles asks for them once", async ({ page }) => {
  const { titlesAsked } = await openEditor(page, null);
  const panel = page.getByTestId("other-titles");
  await expect(panel.getByRole("button", { name: OTHERS[2] })).toBeVisible();
  expect(titlesAsked()).toBe(1);
});
