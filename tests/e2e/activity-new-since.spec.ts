import { test, expect } from "@playwright/test";

// post-page-readers M2: a post's Activity marks where the part you haven't
// seen starts — a "New since your last look" line above the first entry
// someone else added after your last visit, and a quiet "N new" pill by the
// heading. First look: nothing. The e2e DB has one user, so the "someone
// else" is staged by answering the activity API as another viewer.

test.use({ viewport: { width: 1440, height: 1000 } });

test("Activity marks what others added since your last look", async ({ page }) => {
  const res = await page.request.post("/api/production-items", {
    data: {
      title: `E2E new since ${Date.now()}`,
      platform: ["tiktok"],
      postType: "tiktok",
      publishedDate: new Date().toISOString().slice(0, 10),
      brand: "starter-story",
    },
  });
  expect(res.ok(), await res.text()).toBeTruthy();
  const id = (await res.json()).id as string;
  const comment = async (body: string) => {
    const r = await page.request.post(`/api/production-items/${id}/comments`, { data: { body } });
    expect(r.ok(), await r.text()).toBeTruthy();
  };
  await comment("First cut is up, hook lands at 0:03");

  // Everything in the feed reads as written by someone else.
  await page.route(`**/api/production-items/${id}/activity`, async (route) => {
    const r = await route.fetch();
    const json = (await r.json()) as { items: Array<Record<string, unknown>> };
    await route.fulfill({
      response: r,
      json: { ...json, viewerId: "someone-else", items: json.items.map((i) => ({ ...i, isMine: false })) },
    });
  });

  // First look: no line, no pill.
  await page.goto(`/starter-story/content/${id}`);
  await page.waitForLoadState("networkidle");
  const popup = page.getByRole("dialog", { name: "What's new" });
  if (await popup.isVisible()) {
    await popup.getByRole("button", { name: "Got it" }).click();
    await expect(popup).toBeHidden();
  }
  await expect(page.getByText("First cut is up")).toBeVisible();
  await expect(page.getByTestId("activity-new-since")).toHaveCount(0);
  await expect(page.getByTestId("activity-new-count")).toHaveCount(0);

  // Leave, someone replies, come back.
  await page.goto("/starter-story/production");
  await page.waitForLoadState("networkidle");
  await new Promise((r) => setTimeout(r, 1_100));
  await comment("Swapped the end card — ready for review");

  await page.goto(`/starter-story/content/${id}`);
  await page.waitForLoadState("networkidle");
  const line = page.getByTestId("activity-new-since");
  await expect(line).toBeVisible();
  await expect(page.getByTestId("activity-new-count")).toHaveText("1 new");
  // The line sits between the old comment and the new one.
  const order = await page.evaluate(() => {
    const text = document.querySelector("[data-post-activity]")?.textContent ?? "";
    return [text.indexOf("First cut is up"), text.indexOf("New since your last look"), text.indexOf("Swapped the end card")];
  });
  expect(order[0]).toBeGreaterThanOrEqual(0);
  expect(order[0]).toBeLessThan(order[1]);
  expect(order[1]).toBeLessThan(order[2]);

  await page.getByTestId("activity-new-count").click();
  await expect(line).toBeInViewport();
  if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT });

  // Seen now: the next visit starts clean.
  await page.goto("/starter-story/production");
  await page.waitForLoadState("networkidle");
  await page.goto(`/starter-story/content/${id}`);
  await page.waitForLoadState("networkidle");
  await expect(page.getByText("Swapped the end card")).toBeVisible();
  await expect(page.getByTestId("activity-new-since")).toHaveCount(0);
});
