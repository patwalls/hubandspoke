import { test, expect } from "@playwright/test";
import postgres from "postgres";

test.use({ video: process.env.E2E_VIDEO === "1" ? "retain-on-failure" : "off" });

// A video's Derivatives tab with many finished pieces: the ones still moving
// come first and the Published / Killed ones fold behind one "N published"
// toggle, remembered per browser. (Flag derivativesOpenFirst — on for the
// e2e user.)
test("Derivatives tab shows open pieces first and folds the finished ones", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  try {
    const stamp = Date.now();
    const create = async (title: string) => {
      const res = await page.request.post("/api/production-items", {
        data: {
          title,
          platform: ["youtube"],
          postType: "youtube",
          publishedDate: new Date().toISOString().slice(0, 10),
          brand: "starter-story",
        },
      });
      expect(res.ok(), await res.text()).toBeTruthy();
      return (await res.json()).id as string;
    };
    const pillarId = await create(`E2E open-first pillar ${stamp}`);
    await sql`UPDATE production_items SET status = 'Published' WHERE id = ${pillarId}`;
    // Tab order = created_at: finished pieces first, the open ones buried
    // among them — the shape a busy pillar has.
    const plan: [string, string][] = [
      ["published 1", "Published"],
      ["published 2", "Published"],
      ["review", "Review"],
      ["published 3", "Published"],
      ["killed", "Killed"],
      ["published 4", "Published"],
      ["published 5", "Published"],
      ["idea", "Idea"],
    ];
    for (const [i, [name, status]] of plan.entries()) {
      const id = await create(`E2E open-first ${name} ${stamp}`);
      await sql`UPDATE production_items
                   SET pillar_content_item_id = ${pillarId}, status = ${status},
                       created_at = now() - make_interval(mins => ${20 - i})
                 WHERE id = ${id}`;
    }

    await page.goto(`/starter-story/content/${pillarId}?tab=derivatives`);
    await page.evaluate(() => {
      window.localStorage.removeItem("derivatives:show-done");
      window.localStorage.removeItem("derivatives:sort");
    });
    await page.reload();
    const popup = page.getByRole("dialog", { name: "What's new" });
    await popup.getByRole("button", { name: "Got it" }).click({ timeout: 15_000 }).catch(() => {});
    await expect(popup).toBeHidden();

    const rows = page.getByTestId("derivative-row");
    const title = (i: number) => rows.nth(i).getByRole("link").first();
    const toggle = page.getByTestId("derivatives-done-toggle");
    await expect(toggle).toHaveText("5 published · 1 killed");
    await expect(rows).toHaveCount(2);
    await expect(title(0)).toHaveText(`E2E open-first review ${stamp}`);
    await expect(title(1)).toHaveText(`E2E open-first idea ${stamp}`);
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT, fullPage: true });

    await toggle.click();
    await expect(rows).toHaveCount(8);
    await expect(title(2)).toHaveText(`E2E open-first published 1 ${stamp}`);

    // Remembered per browser.
    await page.reload();
    await popup.getByRole("button", { name: "Got it" }).click({ timeout: 5_000 }).catch(() => {});
    await expect(rows).toHaveCount(8);
    await page.getByTestId("derivatives-done-toggle").click();
    await expect(rows).toHaveCount(2);
  } finally {
    await sql.end();
  }
});
