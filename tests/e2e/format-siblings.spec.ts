import { test, expect } from "@playwright/test";
import postgres from "postgres";

// format-copy M4: a format's page shows the same format in other brands —
// views per post and posts there — as one quiet line under the title, each
// brand a link to its version. Names match across "w/" vs "With".
test("a format's page shows how the same format does in other brands", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const otherSlug = `e2e-sib-${stamp}`;
  const base = `E2E Repackage ${stamp}`;
  const marks: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/usage") && r.method() === "POST") {
      const s = (r.postDataJSON() as { mark?: string } | null)?.mark;
      if (s) marks.push(s);
    }
  });
  const errs: string[] = [];
  page.on("console", (m) => m.type() === "error" && errs.push(m.text().slice(0, 300)));
  page.on("pageerror", (e) => errs.push("PAGEERROR " + e.message.slice(0, 300)));
  try {
    await sql`INSERT INTO brands (slug, label) VALUES (${otherSlug}, ${"E2E Newer Brand"})`;
    const [proven] = await sql`
      INSERT INTO formats (name, brand, instructions) VALUES (${`${base} w/ Hook`}, 'starter-story', 'Skill') RETURNING id`;
    const [mine] = await sql`
      INSERT INTO formats (name, brand, instructions) VALUES (${`${base} With Hook`}, ${otherSlug}, 'Skill') RETURNING id`;
    // Three published posts at 10k, 20k, 0 (no view data) → 15k/post, 3 posts.
    for (const views of [10_000, 20_000, 0]) {
      await sql`INSERT INTO production_items (title, brand, status, views, published_date, format)
        VALUES (${`${base} post ${views}`}, 'starter-story', 'Published', ${views}, '2026-11-20', ${`${base} w/ Hook`})`;
    }

    await page.goto(`/${otherSlug}/formats/${mine.id}`);
    const popup = page.getByRole("dialog", { name: "What's new" });
    await popup.getByRole("button", { name: "Got it" }).click({ timeout: 5_000 }).catch(() => {});
    const line = page.getByTestId("format-siblings");
    await expect(line).toBeVisible();
    await expect(line).toContainText("Also in Starter Story 15k/post (3 posts)");
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT, fullPage: true });

    // The link opens that brand's version.
    await line.getByRole("link", { name: "Starter Story" }).click();
    await page.waitForURL(`**/starter-story/formats/${proven.id}`);
    // …which shows this brand's (no posts yet) version back.
    await expect(page.getByTestId("format-siblings")).toContainText("E2E Newer Brand (no posts yet)");
    expect(marks).toContain("formats:siblings:shown");
    expect(marks).toContain("formats:siblings:open");
    expect(errs).toEqual([]);
  } finally {
    await sql`DELETE FROM production_items WHERE brand = 'starter-story' AND format = ${`${base} w/ Hook`}`;
    await sql`DELETE FROM formats WHERE name LIKE ${`${base}%`}`;
    await sql`DELETE FROM brands WHERE slug = ${otherSlug}`.catch(() => {});
    await sql.end();
  }
});
