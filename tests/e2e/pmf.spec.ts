import { test, expect } from "@playwright/test";
import postgres from "postgres";

// /pmf (Analytics) reads usage_events + content_events and says who uses the
// app and for what. Seed one person who opened a dashboard and the clip
// editor today, and check the page counts them the way it says it does.
test("admins see who uses the app and for what on /pmf", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  const name = `Pmf Reader ${Date.now()}`;
  const [user] = await sql<{ id: string }[]>`
    INSERT INTO users (email, name, role) VALUES (${`pmf-${Date.now()}@example.test`}, ${name}, 'creator') RETURNING id`;
  try {
    await sql`INSERT INTO usage_events (user_id, kind, screen, brand) VALUES
      (${user.id}, 'view', '/[brand]', 'starter-story'),
      (${user.id}, 'action', 'modal:clip-editor', 'starter-story'),
      (${user.id}, 'action', 'home:winners', 'starter-story')`;

    // The account menu is the only way in.
    await page.goto("/");
    await page.getByRole("button", { name: "Account menu" }).click();
    await page.getByRole("menuitem", { name: "Analytics" }).click();
    await expect(page).toHaveURL(/\/pmf$/);
    await expect(page.getByRole("heading", { name: "Analytics", level: 1 })).toBeVisible();

    // The six signals, each with a value and a grade.
    for (const key of ["retention", "stickiness", "power", "activation", "breadth", "made-here"]) {
      await expect(page.getByTestId(`pmf-signal-${key}`)).toContainText(/Strong|Okay|Weak|Too early/);
    }

    // The seeded person opened a report and made nothing: a reader.
    const row = page.getByTestId("pmf-people").getByRole("row", { name: new RegExp(name) });
    await expect(row).toContainText("Reads reports");
    // A passive mark (`home:winners` = the strip was on screen) is not a feature.
    await expect(row).toContainText(/Dashboard, Clip editor|Clip editor, Dashboard/);
    await expect(row).not.toContainText("Winners");
    await expect(page.getByTestId("pmf-segment-reads")).toContainText(name);

    // Features nobody used are listed, not hidden.
    await expect(page.getByTestId("pmf-features").getByRole("row", { name: /Dashboard/ }).first()).toContainText(name);
    await page.getByRole("button", { name: "Reporting", exact: true }).click();
    await expect(page.getByTestId("pmf-features").getByRole("row", { name: /Coverage/ })).toBeVisible();
    await expect(page.getByTestId("pmf-features").getByRole("row", { name: /Clip editor/ })).toHaveCount(0);

    // Made-here share is a percentage or a dash, never NaN.
    await expect(page.getByTestId("pmf-made-share")).toHaveText(/^(\d+%|—)$/);
  } finally {
    await sql`DELETE FROM users WHERE id = ${user.id}`;
    await sql.end();
  }
});
