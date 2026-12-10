import { test, expect, type Page } from "@playwright/test";
import postgres from "postgres";

// The cross-post queue folds hot posts that already have a copy on every
// channel their format usually goes to: the curator was dismissing them one
// by one because there was nothing left to post. Three earlier sources of a
// fresh format all went to TikTok + X (the usual). Today two posts in that
// format are doing well: one already copied to TikTok + X (folds), one not
// copied yet (stays in the list).
async function createSource(page: Page, title: string, editorUserId: string): Promise<string> {
  const res = await page.request.post("/api/production-items", {
    data: {
      title,
      platform: ["instagram_reel"],
      postType: "instagram_reel",
      publishedDate: new Date().toISOString().slice(0, 10),
      brand: "starter-story",
      editorUserId,
    },
  });
  expect(res.ok(), await res.text()).toBeTruthy();
  return (await res.json()).id as string;
}

test("posts already on their usual channels fold behind one line", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  try {
    const stamp = Date.now();
    const format = `E2E Done ${stamp}`;
    const session = await (await page.request.get("/api/auth/session")).json();
    const editorUserId = session?.user?.id as string;
    expect(editorUserId).toBeTruthy();

    const account = async (platform: string) => {
      const [row] = await sql`
        INSERT INTO accounts (brand_id, platform, handle)
        SELECT id, ${platform}, ${`e2e_${platform}_${stamp}`} FROM brands WHERE slug = 'starter-story'
        RETURNING id`;
      return row.id as string;
    };
    const ig = await account("instagram");
    const tiktok = await account("tiktok");
    const x = await account("x");
    const crossPost = async (id: string) => {
      for (const [targetAccountId, targetPostType] of [[tiktok, "tiktok"], [x, "x"]]) {
        const cp = await page.request.post(`/api/production-items/${id}/cross-post`, {
          data: { targetAccountId, targetPostType, assign: true, manual: true },
        });
        expect(cp.status(), await cp.text()).toBe(201);
      }
    };

    // The format's habit: three earlier sources (out of the queue's window).
    for (let i = 0; i < 3; i++) {
      const id = await createSource(page, `E2E done earlier ${i} ${stamp}`, editorUserId);
      await sql`
        UPDATE production_items
        SET status = 'Published', format = ${format}, account_id = ${ig}, views = 10,
            published_at = now() - interval '40 days', enrichment_completed_at = now()
        WHERE id = ${id}`;
      await crossPost(id);
    }

    // Today's two hot posts.
    const doneTitle = `E2E already everywhere ${stamp}`;
    const openTitle = `E2E still to post ${stamp}`;
    for (const title of [doneTitle, openTitle]) {
      const id = await createSource(page, title, editorUserId);
      await sql`
        UPDATE production_items
        SET status = 'Published', format = ${format}, account_id = ${ig}, views = 5000,
            published_at = now() - interval '2 hours', enrichment_completed_at = now()
        WHERE id = ${id}`;
      if (title === doneTitle) await crossPost(id);
    }

    const popup = page.getByRole("dialog", { name: "What's new" });
    await page.addLocatorHandler(popup, async () => {
      await popup.getByRole("button", { name: "Got it" }).click();
    });
    await page.goto("/starter-story/queue/cross-post");

    await expect(page.getByRole("button", { name: openTitle })).toBeVisible({ timeout: 15_000 });
    const toggle = page.getByTestId("cross-post-done-toggle");
    await expect(toggle).toHaveText(/1 already on their usual channels/);
    await expect(page.getByRole("button", { name: doneTitle })).toBeHidden();

    // The moment worth seeing: the whole queue in its default (folded) state.
    if (process.env.E2E_SHOT) {
      await page.waitForTimeout(500);
      await page.screenshot({ path: process.env.E2E_SHOT, fullPage: true });
    }

    await toggle.click();
    await expect(page.getByRole("button", { name: doneTitle })).toBeVisible();
    // The choice sticks for this browser.
    await page.reload();
    await expect(page.getByRole("button", { name: doneTitle })).toBeVisible({ timeout: 15_000 });
    await page.getByTestId("cross-post-done-toggle").click();
    await expect(page.getByRole("button", { name: doneTitle })).toBeHidden();
  } finally {
    await sql.end();
  }
});
