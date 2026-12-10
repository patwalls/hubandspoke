import { test, expect } from "@playwright/test";
import postgres from "postgres";

// posts-find-their-format M1: the Formats page says, in one quiet line,
// how many recent posts have no format, and the line opens the Content
// list filtered to exactly those posts ("No format" in the Format filter,
// which used to match the literal text "(No Format)" and find nothing).
test.use({ viewport: { width: 1440, height: 1000 } });

test("Formats page links to the posts with no format, and the filter finds them", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  try {
    const stamp = Date.now();
    const formatName = `E2E Breakdown ${stamp}`;
    const fmt = await page.request.post("/api/formats", { data: { name: formatName, brand: "starter-story" } });
    expect(fmt.ok(), await fmt.text()).toBeTruthy();

    const [account] = await sql`
      INSERT INTO accounts (brand_id, platform, handle)
      SELECT id, 'threads', ${`e2e-nofmt-${stamp}`} FROM brands WHERE slug = 'starter-story'
      RETURNING id`;
    const today = new Date().toISOString().slice(0, 10);
    const create = async (title: string, format: string | null) => {
      const res = await page.request.post("/api/production-items", {
        data: { title, platform: ["threads"], postType: "threads", publishedDate: today, brand: "starter-story" },
      });
      expect(res.ok(), await res.text()).toBeTruthy();
      const id = (await res.json()).id as string;
      await sql`UPDATE production_items SET format = ${format}, account_id = ${account.id}, status = 'Published' WHERE id = ${id}`;
      return id;
    };
    await create(`a post nobody sorted ${stamp}`, null);
    await create(`another unsorted post ${stamp}`, null);
    await create(`a sorted post ${stamp}`, formatName);

    const [{ n }] = await sql`
      SELECT count(*)::int AS n FROM production_items
      WHERE brand = 'starter-story' AND status = 'Published' AND format IS NULL AND deleted_at IS NULL
        AND published_date >= current_date - 90 AND account_id IS NOT NULL`;

    await page.goto("/starter-story/formats");
    const popup = page.getByRole("dialog", { name: "What's new" });
    await popup.getByRole("button", { name: "Got it" }).click({ timeout: 10_000 }).catch(() => {});
    await expect(popup).toBeHidden();

    const line = page.getByTestId("formats-unformatted-link");
    await expect(line).toBeVisible({ timeout: 15_000 });
    await expect(line).toContainText(`${n} posts from the last 90 days have no format`);
    await expect(page.getByText(formatName)).toBeVisible();
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT, fullPage: false });

    await line.click();
    await expect(page).toHaveURL(/\/starter-story\/content\?.*format=/);
    await expect(page.getByText(`a post nobody sorted ${stamp}`)).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(`another unsorted post ${stamp}`)).toBeVisible();
    await expect(page.getByText(`a sorted post ${stamp}`)).toHaveCount(0);
    await expect(page.locator("button", { hasText: "No format" }).first()).toBeVisible();
    if (process.env.E2E_SHOT) {
      await page.screenshot({ path: process.env.E2E_SHOT.replace(/\.png$/, "-content.png"), fullPage: false });
    }
  } finally {
    await sql.end();
  }
});
