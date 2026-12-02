import { test, expect } from "@playwright/test";
import postgres from "postgres";

// The post page says how long a post has sat in its status, beside the
// status chip: muted "5h" normally, amber "waiting 4d" once a hand-off
// (Review / Ready To Publish) is stuck — the same rule as the In Production
// list. Moving the status on the page restarts the clock. When one person
// clearly holds the next step, it says who ("· with Noa", or "with you").
test("a post page says how long the post has waited in its status", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  try {
    const stamp = Date.now();
    const session = await (await page.request.get("/api/auth/session")).json();
    const me = session?.user?.id as string;
    expect(me).toBeTruthy();

    const [mover] = await sql<{ id: string }[]>`
      INSERT INTO users (email, name) VALUES (${`mover-sa-${stamp}@local.test`}, 'Noa Editor')
      RETURNING id`;

    const create = async (title: string, status: string, enteredAgo: string | null) => {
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
      if (enteredAgo) {
        await sql`
          INSERT INTO content_events (content_item_id, user_id, event_type, payload, created_at)
          VALUES (${id}, ${mover.id}, 'status_change',
            ${sql.json({ type: "status_change", from: status === "Assigned" ? "Idea" : "Assigned", to: status })}, now() - ${enteredAgo}::interval)`;
      }
      return id;
    };

    const stuckId = await create(`E2E stuck review ${stamp}`, "Review", "4 days 2 hours");
    const freshId = await create(`E2E fresh review ${stamp}`, "Review", "5 hours 10 minutes");
    const unknownId = await create(`E2E no history ${stamp}`, "Review", null);

    const dismissWhatsNew = async () => {
      const popup = page.getByRole("dialog", { name: "What's new" });
      if (await popup.isVisible()) {
        await popup.getByRole("button", { name: "Got it" }).click();
        await expect(popup).toBeHidden();
      }
    };

    // No known start → nothing beside the status.
    await page.goto(`/starter-story/content/${unknownId}`);
    await page.waitForLoadState("networkidle");
    await dismissWhatsNew();
    await expect(page.getByRole("combobox", { name: "Status" })).toBeVisible();
    await expect(page.getByTestId("post-status-age")).toHaveCount(0);

    // Fresh: a muted hour count, with since-when + who on hover.
    await page.goto(`/starter-story/content/${freshId}`);
    await page.waitForLoadState("networkidle");
    const fresh = page.getByTestId("post-status-age");
    await expect(fresh).toHaveText("5h");
    await expect(fresh).toHaveAttribute("title", /^In Review since .+ · moved by Noa$/);

    // Moving it on the page restarts the clock.
    await page.getByRole("combobox", { name: "Status" }).click();
    await page.getByRole("option", { name: "Assigned" }).click();
    await expect(fresh).toHaveText(/^\d+m$/);

    // Stuck: amber "waiting 4d", the In Production list's rule.
    await page.goto(`/starter-story/content/${stuckId}`);
    await page.waitForLoadState("networkidle");
    await dismissWhatsNew();
    const stuck = page.getByTestId("post-status-age");
    await expect(stuck).toHaveText("waiting 4d");

    // Who holds the next step (M2): one person moves this brand's Review
    // posts on → "· with <first name>"; an Assigned post is with its editor
    // (the reader here → "with you").
    for (let i = 0; i < 6; i++) {
      const doneId = await create(`E2E reviewed ${stamp}-${i}`, "Published", null);
      await sql`
        INSERT INTO content_events (content_item_id, user_id, event_type, payload, created_at)
        VALUES (${doneId}, ${mover.id}, 'status_change',
          ${sql.json({ type: "status_change", from: "Review", to: "Published" })}, now() - interval '1 day')`;
    }
    const heldId = await create(`E2E held review ${stamp}`, "Review", "5 hours 10 minutes");
    await page.goto(`/starter-story/content/${heldId}`);
    await page.waitForLoadState("networkidle");
    await dismissWhatsNew();
    const held = page.getByTestId("post-status-age");
    await expect(held).toHaveText("5h · with Noa");
    await expect(held).toHaveAttribute("title", /With Noa: moved 6 of \d+ of this brand's Review posts on in 30 days/);

    const mineId = await create(`E2E mine assigned ${stamp}`, "Assigned", "2 hours 5 minutes");
    await page.goto(`/starter-story/content/${mineId}`);
    await page.waitForLoadState("networkidle");
    await dismissWhatsNew();
    await expect(page.getByTestId("post-status-age")).toHaveText("2h · with you");

    // The shot: the stuck Review post, now saying whose turn it is.
    await page.goto(`/starter-story/content/${stuckId}`);
    await page.waitForLoadState("networkidle");
    await dismissWhatsNew();
    await expect(page.getByTestId("post-status-age")).toHaveText("waiting 4d · with Noa");

    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT, fullPage: false });
  } finally {
    await sql.end();
  }
});
