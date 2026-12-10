import { test, expect } from "@playwright/test";
import postgres from "postgres";
// Pure helper (no DB, no server code): the key the review checks a stored
// suggestion against, so the spec can seed picks the way the worker writes them.
import { formatsKey } from "../../src/lib/formats/bulk-suggest";

test.use({ video: process.env.E2E_VIDEO === "1" ? "retain-on-failure" : "off" });

// Formats page → "Suggest formats": the worker's picks for posts with no
// format, grouped by format, all ticked. Untick one, set the rest in one
// click; only the ticked post gets the format. (The worker's sort itself is
// covered by bulk-format-suggest.integration.test.ts; here the picks are
// seeded as it would store them.)
test("suggested formats are reviewed and set in bulk from the Formats page", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  const stamp = Date.now();
  const formatName = `E2E Bulk Episode ${stamp}`;
  const ids: string[] = [];
  try {
    const fmtRes = await page.request.post("/api/formats", { data: { name: formatName, brand: "starter-story" } });
    expect(fmtRes.ok(), await fmtRes.text()).toBeTruthy();

    const today = new Date().toISOString().slice(0, 10);
    const [account] = await sql`SELECT a.id FROM accounts a JOIN brands b ON b.id = a.brand_id WHERE b.slug = 'starter-story' LIMIT 1`;
    for (const title of [`bulk one ${stamp}`, `bulk two ${stamp}`]) {
      const res = await page.request.post("/api/production-items", {
        data: { title, platform: ["YouTube"], postType: "youtube_long", publishedDate: today, brand: "starter-story" },
      });
      expect(res.ok(), await res.text()).toBeTruthy();
      ids.push((await res.json()).id as string);
    }
    await sql`UPDATE production_items SET format = NULL, status = 'Published', account_id = ${account.id} WHERE id = ANY(${ids})`;
    const names = (await sql`SELECT name FROM formats WHERE brand = 'starter-story'`).map((r) => r.name as string);
    const key = formatsKey(names);
    for (const id of ids) {
      await sql`INSERT INTO format_suggestions (production_item_id, brand, format_name, reason, why, formats_key)
                VALUES (${id}, 'starter-story', ${formatName}, 'ai', 'Full-length video on the channel', ${key})`;
    }

    await page.goto("/starter-story/formats");
    const popup = page.getByRole("dialog", { name: "What's new" });
    await popup.getByRole("button", { name: "Got it" }).click({ timeout: 15_000 }).catch(() => {});
    await page.getByTestId("formats-suggest-open").click({ timeout: 15_000 });

    const dialog = page.getByTestId("format-suggestions-dialog");
    const group = dialog.getByTestId("format-suggestions-group").filter({ hasText: formatName });
    await expect(group.getByTestId("format-suggestion-row")).toHaveCount(2, { timeout: 15_000 });
    await expect(group).toContainText("Full-length video on the channel");
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT });

    await group.getByRole("checkbox", { name: `Set ${formatName} on bulk two ${stamp}` }).uncheck();
    const accept = dialog.getByTestId("format-suggestions-accept");
    await expect(accept).toContainText(/Set \d+ format/);
    await accept.click();
    // The set post leaves the review; the unticked one stays for later.
    await expect(group.getByTestId("format-suggestion-row")).toHaveCount(1, { timeout: 10_000 });
    await expect(group).toContainText(`bulk two ${stamp}`);

    const formatOf = async (i: number) => (await sql`SELECT format FROM production_items WHERE id = ${ids[i]}`)[0].format;
    expect(await formatOf(0)).toBe(formatName);
    expect(await formatOf(1)).toBeNull();
  } finally {
    await sql`DELETE FROM production_items WHERE id = ANY(${ids})`.catch(() => {});
    await sql`DELETE FROM formats WHERE brand = 'starter-story' AND name = ${formatName}`.catch(() => {});
    await sql`SELECT graphile_worker.remove_job('format-suggest:starter-story')`.catch(() => {});
    await sql.end();
  }
});
