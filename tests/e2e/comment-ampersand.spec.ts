import { test, expect } from "@playwright/test";
import postgres from "postgres";

// "Review & publish" — the words every hand-in mention carries — reached
// people as "Review &amp; publish" in the mention email, the bell and My Work:
// the notification excerpt was stored HTML-escaped and every sink escaped it
// again. The excerpt now holds real characters (commentExcerpt), and My Work's
// comment previews decode too. Rita is seeded straight into the DB with no
// password, so her mention lands as a bell row (no email in e2e).

test.use({ viewport: { width: 1600, height: 1000 } });

test("comments with & read as & in notifications and My Work", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  try {
    const stamp = Date.now();
    const res = await page.request.post("/api/production-items", {
      data: {
        title: `E2E ampersand ${stamp}`,
        platform: ["tiktok"],
        postType: "tiktok",
        publishedDate: new Date().toISOString().slice(0, 10),
        brand: "starter-story",
      },
    });
    expect(res.ok(), await res.text()).toBeTruthy();
    const id = (await res.json()).id as string;

    const [rita] = await sql<{ id: string }[]>`
      INSERT INTO users (email, name) VALUES (${`rita-amp-${stamp}@local.test`}, 'Rita Reviewer')
      RETURNING id`;
    // Assigned to me, so the comment shows under My Work → Recent comments.
    await sql`
      UPDATE production_items
      SET status = 'Assigned', editor_user_id = (SELECT id FROM users WHERE email = 'e2e@local.test')
      WHERE id = ${id}`;

    const posted = await page.request.post(`/api/production-items/${id}/comments`, {
      data: {
        body: `<p><span data-type="mention" data-id="${rita.id}">@Rita Reviewer</span> Review &amp; publish. 5 &lt; 6</p>`,
      },
    });
    expect(posted.ok(), await posted.text()).toBeTruthy();

    // The mention's stored excerpt (what the bell and the email quote) has real characters.
    await expect
      .poll(async () => {
        const [n] = await sql<{ excerpt: string | null }[]>`
          SELECT payload->>'excerpt' AS excerpt FROM notifications
          WHERE user_id = ${rita.id} AND kind = 'mention'`;
        return n?.excerpt ?? "";
      })
      .toBe("@Rita Reviewer Review & publish. 5 < 6");

    // My Work lists comments from other people on my posts: Rita answers.
    await sql`
      INSERT INTO content_comments (content_item_id, user_id, body, created_at)
      VALUES (${id}, ${rita.id}, '<p>Published &amp; linked. 5 &lt; 6</p>', now())`;

    await page.goto("/my-work");
    await page.waitForLoadState("networkidle");
    const popup = page.getByRole("dialog", { name: "What's new" });
    if (await popup.isVisible()) {
      await popup.getByRole("button", { name: "Got it" }).click();
      await expect(popup).toBeHidden();
    }
    const recent = page.getByRole("heading", { name: "Recent comments" }).locator("xpath=../..");
    await expect(recent).toContainText("Published & linked. 5 < 6");
    await expect(recent).not.toContainText("&amp;");
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT, fullPage: true });
  } finally {
    await sql.end();
  }
});
