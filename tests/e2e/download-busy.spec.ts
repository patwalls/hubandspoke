import { test, expect, type Download } from "@playwright/test";
import postgres from "postgres";

// A media Download fetches the whole file before the browser saves it (S3 is
// cross-origin, so `<a download>` can't be used). For a video that is seconds
// of nothing happening, and people clicked again — downloads by the same
// person 0–2 s apart showed up in usage. The button now shows it's working
// and ignores clicks until the file is saved: one click, one file.

test("Download shows it's working and a second click doesn't save the file twice", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  try {
    const stamp = Date.now();
    const res = await page.request.post("/api/production-items", {
      data: {
        title: `E2E download ${stamp}`,
        platform: ["instagram_post"],
        postType: "instagram_post",
        publishedDate: new Date().toISOString().slice(0, 10),
        brand: "starter-story",
      },
    });
    expect(res.ok(), await res.text()).toBeTruthy();
    const id = (await res.json()).id as string;
    // A same-origin image stands in for the S3 file (no S3 in e2e).
    await sql`UPDATE production_items SET status = 'Ready To Publish', enrichment_completed_at = now() WHERE id = ${id}`;
    await sql`
      INSERT INTO content_drafts (production_item_id, version, is_current, content, field_schema_snapshot, generated_by)
      VALUES (${id}, 1, true, ${sql.json({ caption: `One slide ${stamp}`, slides: [{ imageUrl: "/brands/matg.jpg" }] })}, ${sql.json({ version: 1, fields: [] })}, 'user')`;

    const popup = page.getByRole("dialog", { name: "What's new" });
    await page.addLocatorHandler(popup, async () => {
      await popup.getByRole("button", { name: "Got it" }).click();
    });
    await page.goto(`/starter-story/content/${id}`);
    const img = page.locator(`img[src="/brands/matg.jpg"]`);
    await expect(img).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => img.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);

    // From here the file is slow, like a video off S3.
    await page.route("**/brands/matg.jpg", async (route) => {
      await new Promise((r) => setTimeout(r, 2_500));
      await route.continue();
    });
    const downloads: Download[] = [];
    page.on("download", (d) => downloads.push(d));

    await img.hover();
    const button = page.getByRole("button", { name: "Download image" }).first();
    await expect(button).toBeVisible();
    await button.click();
    // It says it's working while the bytes come down…
    await expect(button).toHaveAttribute("aria-busy", "true");
    await expect(button).toHaveAttribute("title", "Downloading…");
    await page.mouse.move(5, 5); // …and stays showing after the mouse leaves the image.
    await expect(button).toBeVisible();
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT });
    // An impatient second click is ignored.
    await button.click({ force: true });

    await expect.poll(() => downloads.length, { timeout: 15_000 }).toBe(1);
    await page.waitForTimeout(4_000); // a second fetch would have landed by now
    expect(downloads).toHaveLength(1);
    await expect(button).not.toHaveAttribute("aria-busy", "true");
  } finally {
    await sql.end();
  }
});
