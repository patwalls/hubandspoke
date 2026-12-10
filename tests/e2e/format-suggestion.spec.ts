import { test, expect } from "@playwright/test";
import postgres from "postgres";

test.use({ video: process.env.E2E_VIDEO === "1" ? "retain-on-failure" : "off" });

// A post with no format whose copy on another platform has one shows that
// format as a one-click chip beside the empty Format chip ("+ <format>").
// Clicking sets the format; a post with no copy and no usual shows nothing.
test("a post with no format offers its copy's format in one click", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  try {
    const stamp = Date.now();
    const formatName = `E2E Sheets UI ${stamp}`;
    const fmtRes = await page.request.post("/api/formats", {
      data: { name: formatName, brand: "starter-story" },
    });
    expect(fmtRes.ok(), await fmtRes.text()).toBeTruthy();

    const today = new Date().toISOString().slice(0, 10);
    const create = async (title: string, postType: string) => {
      const res = await page.request.post("/api/production-items", {
        data: { title, platform: [postType], postType, publishedDate: today, brand: "starter-story" },
      });
      expect(res.ok(), await res.text()).toBeTruthy();
      return (await res.json()).id as string;
    };
    const title = `we interviewed app founders all year ${stamp}`;
    const copyId = await create(title, "linkedin");
    await sql`UPDATE production_items SET format = ${formatName} WHERE id = ${copyId}`;
    const bareId = await create(title, "threads");
    await sql`UPDATE production_items SET format = NULL WHERE id = ${bareId}`;
    const loneId = await create(`a post nobody copied ${stamp}`, "threads");
    await sql`UPDATE production_items SET format = NULL WHERE id = ${loneId}`;

    await page.goto(`/starter-story/content/${bareId}`);
    const popup = page.getByRole("dialog", { name: "What's new" });
    await popup.getByRole("button", { name: "Got it" }).click({ timeout: 15_000 }).catch(() => {});
    await expect(popup).toBeHidden();

    const chip = page.getByTestId("format-suggestion");
    await expect(chip).toBeVisible({ timeout: 15_000 });
    await expect(chip).toHaveText(formatName);
    await expect(page.getByRole("button", { name: "Format" })).toContainText("Select format");
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT, fullPage: false });

    await chip.click();
    await expect(page.getByRole("button", { name: "Format" })).toContainText(formatName);
    await expect(chip).toHaveCount(0);
    await expect
      .poll(async () => (await sql`SELECT format FROM production_items WHERE id = ${bareId}`)[0].format, { timeout: 10_000 })
      .toBe(formatName);

    await page.goto(`/starter-story/content/${loneId}`);
    await expect(page.getByRole("button", { name: "Format" })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("format-suggestion")).toHaveCount(0);
  } finally {
    await sql.end();
  }
});
