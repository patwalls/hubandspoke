import { test, expect } from "@playwright/test";
import postgres from "postgres";

// Formats list → each row's Setup column says what the format has set up
// (Skill, Clips, Design, …) and names a missing Skill, so a survey reads
// from the list instead of opening every format.
test("the Formats list shows each format's setup", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  const prefix = `E2E format-setup ${Date.now()}`;
  try {
    await sql`
      INSERT INTO formats (name, brand, instructions, is_clippable_format, design_template)
      VALUES
        (${prefix + " A full"}, 'starter-story', 'Open on the number.', true, ${sql.json({ pages: [] })}),
        (${prefix + " B bare"}, 'starter-story', NULL, false, NULL)`;

    await page.goto("/starter-story/formats");
    const popup = page.getByRole("dialog", { name: "What's new" });
    await popup.getByRole("button", { name: "Got it" }).click({ timeout: 5_000 }).catch(() => {});

    const full = page.getByRole("row").filter({ hasText: `${prefix} A full` });
    const bare = page.getByRole("row").filter({ hasText: `${prefix} B bare` });
    await expect(full.getByTestId("format-setup")).toHaveText(/Skill.*Clips.*Design/);
    await expect(full.getByTestId("format-setup")).not.toContainText("No skill");
    await expect(bare.getByTestId("format-setup")).toHaveText("No skill");

    // Hovering the Skill chip reads the Skill without opening the format.
    await expect(bare.getByTestId("format-skill-chip")).toHaveCount(0);
    await full.getByTestId("format-skill-chip").hover();
    await expect(page.getByTestId("format-skill-peek")).toHaveText("Open on the number.");
    await expect(page).toHaveURL(/\/starter-story\/formats$/);

    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT, fullPage: true });
  } finally {
    await sql`DELETE FROM formats WHERE brand = 'starter-story' AND name LIKE ${prefix + "%"}`;
    await sql.end();
  }
});
