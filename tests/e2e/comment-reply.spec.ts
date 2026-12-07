import { test, expect } from "@playwright/test";
import postgres from "postgres";

// "Reply to <first name>" (mentions-land M2): arriving on a comment from a
// mention link, its Reply shows without hovering; one click puts "@<them> " in
// the comment box, so the answer reaches them as a mention. Your own comments
// offer no Reply. The other person is seeded straight into the DB, as in
// content-handoff.spec.ts.

test.use({ viewport: { width: 1600, height: 1000 } });

test("reply to the comment a mention link landed on", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  try {
    const stamp = Date.now();
    const res = await page.request.post("/api/production-items", {
      data: {
        title: `E2E comment reply ${stamp}`,
        platform: ["tiktok"],
        postType: "tiktok",
        publishedDate: new Date().toISOString().slice(0, 10),
        brand: "starter-story",
      },
    });
    expect(res.ok(), await res.text()).toBeTruthy();
    const id = (await res.json()).id as string;

    const [rita] = await sql<{ id: string }[]>`
      INSERT INTO users (email, name) VALUES (${`rita-${stamp}@local.test`}, 'Rita Reviewer')
      RETURNING id`;
    const mine = await page.request.post(`/api/production-items/${id}/comments`, {
      data: { body: "First cut is up, take a look when you can." },
    });
    expect(mine.ok(), await mine.text()).toBeTruthy();
    const mineId = ((await mine.json()) as { comment: { id: string } }).comment.id;
    const [theirs] = await sql<{ id: string }[]>`
      INSERT INTO content_comments (content_item_id, user_id, body, created_at)
      VALUES (${id}, ${rita.id}, '<p>Can you swap the hook for the line at 0:42?</p>', now())
      RETURNING id`;

    await page.goto(`/starter-story/content/${id}#comment-${theirs.id}`);
    await page.waitForLoadState("networkidle");
    const popup = page.getByRole("dialog", { name: "What's new" });
    if (await popup.isVisible()) {
      await popup.getByRole("button", { name: "Got it" }).click();
      await expect(popup).toBeHidden();
    }

    const row = page.locator(`[data-comment-id="${theirs.id}"]:visible`);
    const reply = row.getByRole("button", { name: "Reply to Rita" });
    // Shown without hovering on the comment you arrived on…
    await expect(reply).toBeVisible();
    await expect(reply).toHaveCSS("opacity", "1");
    // …and never on your own.
    await expect(
      page.locator(`[data-comment-id="${mineId}"]:visible`).getByTestId("comment-reply"),
    ).toHaveCount(0);

    await reply.click();
    const box = page.locator(".ProseMirror:visible").last();
    await expect(box).toContainText("@Rita Reviewer");
    await expect(box).toBeFocused();
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT });

    await page.keyboard.type("done, swapped it");
    await page.getByRole("button", { name: "Post comment" }).filter({ visible: true }).click();

    // The reply posted with Rita mentioned.
    await expect
      .poll(async () => {
        const [c] = await sql<{ body: string }[]>`
          SELECT body FROM content_comments
          WHERE content_item_id = ${id} AND body LIKE '%swapped it%'`;
        return c?.body ?? "";
      })
      .toContain(`data-id="${rita.id}"`);
  } finally {
    await sql.end();
  }
});
