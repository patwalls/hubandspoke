import { test, expect } from "@playwright/test";
import postgres from "postgres";

test.use({ video: process.env.E2E_VIDEO === "1" ? "retain-on-failure" : "off" });

// A source post's header says where its cross-posts stand ("Copies LinkedIn ·
// Threads ✓ · X ✓"), copies still to act on first; clicking it opens the
// Derivatives tab. A post with no copies shows nothing.
test("source post shows where its copies stand, and opens Derivatives on click", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  try {
    const stamp = Date.now();
    const create = async (title: string, postType: string) => {
      const res = await page.request.post("/api/production-items", {
        data: { title, platform: [postType], postType, publishedDate: new Date().toISOString().slice(0, 10), brand: "starter-story" },
      });
      expect(res.ok(), await res.text()).toBeTruthy();
      return (await res.json()).id as string;
    };
    const sourceId = await create(`E2E copies source ${stamp}`, "tiktok");
    await sql`UPDATE production_items SET status = 'Published', published_date = current_date WHERE id = ${sourceId}`;
    const copies: [string, string][] = [
      ["x", "Published"],
      ["threads", "Published"],
      ["linkedin", "Ready To Publish"],
      ["facebook_post", "Killed"],
    ];
    for (const [i, [postType, status]] of copies.entries()) {
      const id = await create(`E2E copy ${postType} ${stamp}`, postType);
      await sql`UPDATE production_items
                   SET reposted_from_item_id = ${sourceId}, source_type = 'cross_post', status = ${status},
                       created_at = now() - make_interval(mins => ${10 - i})
                 WHERE id = ${id}`;
    }
    const loneId = await create(`E2E copies lone ${stamp}`, "tiktok");

    await page.goto(`/starter-story/content/${sourceId}`);
    const popup = page.getByRole("dialog", { name: "What's new" });
    await popup.getByRole("button", { name: "Got it" }).click({ timeout: 15_000 }).catch(() => {});
    await expect(popup).toBeHidden();

    const line = page.getByTestId("copies-line");
    await expect(line).toBeVisible({ timeout: 15_000 });
    // Not-live first, killed last.
    await expect(line).toHaveText(/^Copies\s*LinkedIn\s*·\s*Threads\s*·\s*X\s*·\s*Facebook$/);
    await expect(line.getByLabel("live")).toHaveCount(2);
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT, fullPage: false });

    await line.click();
    await expect(page).toHaveURL(/tab=derivatives/);
    await expect(page.getByTestId("derivative-row")).toHaveCount(4);

    await page.goto(`/starter-story/content/${loneId}`);
    await expect(page.getByTitle("Actions for this post")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("copies-line")).toHaveCount(0);
  } finally {
    await sql.end();
  }
});
