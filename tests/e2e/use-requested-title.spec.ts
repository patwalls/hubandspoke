import { test, expect } from "@playwright/test";
import { createDefaultDoc } from "../../src/lib/clip-editor/doc";

// titles-learn M2: a comment on an editor-rendered clip that asks for a new
// title shows "New title: … [Use this title]"; the click saves it into the
// clip and opens the clip editor to re-export, and the line then reads
// "In the clip". The worker's read (requested_title) and the render/editor
// endpoints are stood in for by the test (no worker, renders or S3 in e2e);
// the post, the comment and the page are the real app.

test.use({ viewport: { width: 1600, height: 1000 } });

const IDEA_ID = "00000000-0000-4000-8000-00000000e17e";
const WANT = "This $500 Hike Started a Fossil Business.";

test("Use this title puts the asked-for title in the clip and opens the editor", async ({ page }) => {
  const res = await page.request.post("/api/production-items", {
    data: {
      title: `E2E requested title ${Date.now()}`,
      platform: ["instagram"],
      postType: "instagram_reel",
      publishedDate: new Date().toISOString().slice(0, 10),
      brand: "starter-story",
    },
  });
  expect(res.ok(), await res.text()).toBeTruthy();
  const id = (await res.json()).id as string;
  const posted = await page.request.post(`/api/production-items/${id}/comments`, {
    data: { body: `<p>Thanks! Could we update the title to this: ${WANT} All set after this.</p>` },
  });
  expect(posted.status()).toBe(201);
  const commentId = (await posted.json()).comment.id as string;

  // The worker's answer, as the activity route returns it once read.
  await page.route(/\/api\/production-items\/[^/]+\/activity$/, async (route) => {
    const real = await route.fetch();
    const json = await real.json();
    for (const it of json.items) if (it.id === commentId) Object.assign(it, { requestedTitle: WANT, titleUsedAt: null });
    await route.fulfill({ json });
  });
  let used = 0;
  await page.route(/\/api\/comments\/[^/]+\/use-title$/, (route) => {
    used++;
    return route.fulfill({ json: { clipIdeaId: IDEA_ID, title: WANT } });
  });
  await page.route(/\/api\/production-items\/[^/]+\/clip-render-status$/, (route) =>
    route.fulfill({
      json: {
        render: {
          id: "r1", clipEditId: "e1", productionItemId: id, state: "done", progress: 100, error: null,
          durationSec: 32, renderSeconds: 41, createdAt: new Date().toISOString(), finishedAt: new Date().toISOString(),
        },
        clipIdeaId: IDEA_ID,
        canEdit: true,
      },
    }),
  );
  await page.route(/\/api\/clip-ideas\/[^/]+\/editor$/, (route) => {
    if (route.request().method() !== "GET") return route.fulfill({ json: { revision: 3 } });
    return route.fulfill({
      json: {
        clipIdea: { id: IDEA_ID, status: "accepted", hook: WANT, angle: "", rationale: "", startSec: 10, endSec: 26, targetFormat: null, acceptedProductionItemId: id },
        brand: "starter-story",
        formatLook: null,
        edit: { id: "e1", revision: 2, doc: createDefaultDoc({ startSec: 10, endSec: 26, hook: WANT }) },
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

  const line = page.getByTestId("requested-title").first();
  await expect(line).toBeVisible();
  await expect(line).toContainText(WANT);
  if (process.env.E2E_SHOT) {
    await line.scrollIntoViewIfNeeded();
    await page.screenshot({ path: process.env.E2E_SHOT });
  }

  await line.getByRole("button", { name: "Use this title" }).click();
  await expect(page.getByRole("dialog").filter({ hasText: /The (Clip|Post)/ }).first()).toBeVisible();
  expect(used).toBe(1);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("requested-title-used").first()).toContainText("In the clip");
});

test("a comment that asks for no title shows no title line", async ({ page }) => {
  const res = await page.request.post("/api/production-items", {
    data: { title: `E2E no title ask ${Date.now()}`, platform: ["tiktok"], postType: "tiktok", publishedDate: new Date().toISOString().slice(0, 10), brand: "starter-story" },
  });
  const id = (await res.json()).id as string;
  await page.request.post(`/api/production-items/${id}/comments`, { data: { body: "<p>The current title card works, thanks!</p>" } });
  await page.goto(`/starter-story/content/${id}`);
  await page.waitForLoadState("networkidle");
  await expect(page.getByTestId("comment-row").first()).toBeVisible();
  await expect(page.getByTestId("requested-title")).toHaveCount(0);
});
