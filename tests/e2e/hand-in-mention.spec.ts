import { test, expect } from "@playwright/test";
import postgres from "postgres";

// People hand a post in by moving it to Review from the status menu, then
// writing a note that opens with the same @mention every time. After the move
// the comment box starts with "@<who you named last time on this brand> ",
// caret after it: type the rest (or nothing) and post.
test("a move to Review starts the note with who you usually hand in to", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  try {
    const stamp = Date.now();
    const session = await (await page.request.get("/api/auth/session")).json();
    const me = session?.user?.id as string;
    expect(me).toBeTruthy();

    const [reviewer] = await sql<{ id: string }[]>`
      INSERT INTO users (email, name) VALUES (${`reviewer-him-${stamp}@local.test`}, 'Rita Reviewer')
      RETURNING id`;

    const create = async (title: string, status: string) => {
      const res = await page.request.post("/api/production-items", {
        data: {
          title,
          platform: ["tiktok"],
          postType: "tiktok",
          publishedDate: new Date().toISOString().slice(0, 10),
          brand: "starter-story",
          editorUserId: me,
        },
      });
      expect(res.ok(), await res.text()).toBeTruthy();
      const id = (await res.json()).id as string;
      await sql`UPDATE production_items SET status = ${status} WHERE id = ${id}`;
      return id;
    };

    // Yesterday's hand-in: my move to Review, my note naming Rita 20 s later.
    const pastId = await create(`E2E hand-in past ${stamp}`, "Published");
    await sql`
      INSERT INTO content_events (content_item_id, user_id, event_type, payload, created_at)
      VALUES (${pastId}, ${me}, 'status_change',
        ${sql.json({ type: "status_change", from: "Assigned", to: "Review" })}, now() - interval '1 day')`;
    await sql`
      INSERT INTO content_comments (content_item_id, user_id, body, created_at)
      VALUES (${pastId}, ${me},
        ${`<p><span class="mention" data-type="mention" data-id="${reviewer.id}" data-label="Rita Reviewer">@Rita Reviewer</span> Review &amp; publish.</p>`},
        now() - interval '1 day' + interval '20 seconds')`;

    const mineId = await create(`E2E hand-in mine ${stamp}`, "Assigned");

    await page.goto(`/starter-story/content/${mineId}`);
    await page.waitForLoadState("networkidle");
    const popup = page.getByRole("dialog", { name: "What's new" });
    if (await popup.isVisible()) {
      await popup.getByRole("button", { name: "Got it" }).click();
      await expect(popup).toBeHidden();
    }

    const box = page.locator(".ProseMirror:visible").last();
    await expect(box).not.toContainText("@Rita");

    await page.getByRole("combobox", { name: "Status" }).click();
    await page.getByRole("option", { name: "Review", exact: true }).click();

    await expect(box).toContainText("@Rita Reviewer");
    await expect(box.locator('span[data-type="mention"]')).toHaveCount(1);
    await expect(box).toBeFocused();
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT, fullPage: true });

    // The caret sits after the mention: typing finishes the note.
    await page.keyboard.type("Review & publish.");
    const posted = page.waitForResponse(
      (r) => r.url().endsWith(`/api/production-items/${mineId}/comments`) && r.request().method() === "POST",
    );
    await page.keyboard.press("ControlOrMeta+Enter");
    expect((await posted).status()).toBe(201);

    const comments = await sql<{ body: string }[]>`
      SELECT body FROM content_comments WHERE content_item_id = ${mineId}`;
    expect(comments).toHaveLength(1);
    expect(comments[0].body).toContain(`data-id="${reviewer.id}"`);
    expect(comments[0].body).toContain("Review &amp; publish.");
  } finally {
    await sql.end();
  }
});
