import { test, expect } from "@playwright/test";
import postgres from "postgres";

// A bell row says where its post stands now, so the reader needn't open it to
// check: "now in Review · 3h" when the post moved after the notification,
// amber "still in Review · waiting 4d" when it has sat since, and nothing
// extra when the post's status history is unknown.
test("bell rows say where each post stands now", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  try {
    const stamp = Date.now();
    const session = await (await page.request.get("/api/auth/session")).json();
    const me = session?.user?.id as string;
    expect(me).toBeTruthy();

    const create = async (
      title: string,
      status: string,
      enteredAgo: string | null,
      notifiedAgo: string,
    ) => {
      const res = await page.request.post("/api/production-items", {
        data: {
          title,
          platform: ["tiktok"],
          postType: "tiktok",
          publishedDate: new Date().toISOString().slice(0, 10),
          brand: "starter-story",
        },
      });
      expect(res.ok(), await res.text()).toBeTruthy();
      const id = (await res.json()).id as string;
      await sql`UPDATE production_items SET status = ${status} WHERE id = ${id}`;
      if (enteredAgo) {
        await sql`
          INSERT INTO content_events (content_item_id, user_id, event_type, payload, created_at)
          VALUES (${id}, ${me}, 'status_change',
            ${sql.json({ type: "status_change", from: "Assigned", to: status })}, now() - ${enteredAgo}::interval)`;
      }
      // Self-assignments never notify and this DB has one user, so the
      // notification a teammate's assignment would create is written here.
      await sql`INSERT INTO notifications (user_id, kind, content_item_id, payload, created_at)
        VALUES (${me}, 'assigned', ${id}, ${sql.json({ kind: "assigned", title })}, now() - ${notifiedAgo}::interval)`;
      return id;
    };

    const moved = `E2E bell moved ${stamp}`;
    const stuck = `E2E bell stuck ${stamp}`;
    const unknown = `E2E bell unknown ${stamp}`;
    await create(moved, "Review", "3 hours 5 minutes", "1 day");
    await create(stuck, "Review", "4 days 2 hours", "1 hour");
    await create(unknown, "Review", null, "2 hours");

    await page.goto("/starter-story/production");
    await page.waitForLoadState("networkidle");
    const popup = page.getByRole("dialog", { name: "What's new" });
    if (await popup.isVisible()) {
      await popup.getByRole("button", { name: "Got it" }).click();
      await expect(popup).toBeHidden();
    }

    await page.getByRole("button", { name: "Notifications" }).click();
    // Bell rows only (the In Production list links the same titles).
    const row = (t: string) =>
      page.locator("a:has([data-notification-platform])", { hasText: t });
    await expect(row(moved).getByTestId("notification-status")).toHaveText("· now in Review · 3h");
    const stuckStatus = row(stuck).getByTestId("notification-status");
    await expect(stuckStatus).toHaveText("· still in Review · waiting 4d");
    await expect(stuckStatus).toHaveAttribute("title", /^In Review since /);
    await expect(row(unknown)).toBeVisible();
    await expect(row(unknown).getByTestId("notification-status")).toHaveCount(0);
    if (process.env.E2E_SHOT) {
      // In Production's background refresh can take focus and close the
      // popover mid-animation; take the shot on a quieter page.
      await page.goto("/my-work");
      await page.waitForLoadState("networkidle");
      await page.getByRole("button", { name: "Notifications" }).click();
      await expect(row(moved).getByTestId("notification-status")).toBeVisible();
      await page.waitForTimeout(400);
      await page.screenshot({ path: process.env.E2E_SHOT });
    }
  } finally {
    await sql.end();
  }
});
