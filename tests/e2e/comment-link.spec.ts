import { test, expect } from "@playwright/test";

// A mention / comment notification links to `#comment-<id>` (mentions-land M1):
// the post page scrolls that comment into view and flashes it, so you don't hunt
// for it down a long Activity feed. A link to a comment that's gone does nothing.

test.use({ viewport: { width: 1600, height: 1000 } });

test("a link to a comment lands on that comment, highlighted", async ({ page }) => {
  const res = await page.request.post("/api/production-items", {
    data: {
      title: `E2E comment link ${Date.now()}`,
      platform: ["tiktok"],
      postType: "tiktok",
      publishedDate: new Date().toISOString().slice(0, 10),
      brand: "starter-story",
    },
  });
  expect(res.ok(), await res.text()).toBeTruthy();
  const id = (await res.json()).id as string;

  // A long thread, so the one we link to is well down the feed.
  const ids: string[] = [];
  for (let i = 1; i <= 20; i++) {
    const body =
      i === 16 ? "Can you swap the hook for the line at 0:42? It lands harder." : `Note ${i}: looks fine`;
    const r = await page.request.post(`/api/production-items/${id}/comments`, { data: { body } });
    expect(r.ok(), await r.text()).toBeTruthy();
    ids.push(((await r.json()) as { comment: { id: string } }).comment.id);
  }
  const target = ids[15];

  await page.goto(`/starter-story/content/${id}#comment-${target}`);
  await page.waitForLoadState("networkidle");
  const popup = page.getByRole("dialog", { name: "What's new" });
  if (await popup.isVisible()) {
    await popup.getByRole("button", { name: "Got it" }).click();
    await expect(popup).toBeHidden();
  }

  const row = page.locator(`[data-comment-id="${target}"]:visible`);
  await expect(row).toHaveAttribute("data-comment-landed", "");
  // It was below the fold; the page scrolled down to it.
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(200);
  await expect(row).toBeInViewport();
  await expect(row).toContainText("swap the hook");
  if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT });

  // The flash fades; the comment stays where it is.
  await expect(row).not.toHaveAttribute("data-comment-landed", "", { timeout: 8000 });

  // A link to a comment that no longer exists just opens the post.
  await page.goto(`/starter-story/content/${id}#comment-00000000-0000-4000-8000-000000000000`);
  await page.waitForLoadState("networkidle");
  await expect(page.locator("[data-comment-landed]")).toHaveCount(0);
  await expect(page.locator(`[data-comment-id="${target}"]:visible`)).toBeVisible();
});
