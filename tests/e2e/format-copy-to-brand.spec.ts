import { test, expect } from "@playwright/test";
import postgres from "postgres";

// Format page → Actions → "Copy to another brand…" (format-copy M2).
// A producer setting up a newer brand read an existing brand's format pages
// one by one and rebuilt each format by hand. From that page, one dialog now
// makes the copy in the other brand — Skill, clip settings and clip look
// included — and lands on the copy so accounts/pillar get picked there.
test("a format page copies its format into another brand, look included", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  const stamp = Date.now();
  const targetSlug = `e2e-copy-${stamp}`;
  const sourceName = `E2E page copy ${stamp}`;
  // A real (minimal) clip look — the format page renders it.
  const look = { version: 1, background: `#${String(stamp % 1000000).padStart(6, "0")}`, video: { fit: "contain", yPct: 50, panXPct: 50, scalePct: 100, panYPct: 50, radiusPct: 0 }, layers: [] };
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
    await sql`INSERT INTO brands (slug, label) VALUES (${targetSlug}, ${"E2E New Brand"})`;
    const [source] = await sql`
      INSERT INTO formats (name, brand, instructions, view_threshold, is_clippable_format,
                           clip_target_post_type, clip_aspect_ratio, clip_template, clip_template_updated_at)
      VALUES (${sourceName}, 'starter-story', 'Cut the best 30 seconds. Hook on screen.', 4000, true,
              'instagram_reel', '9:16', ${sql.json(look)}, now())
      RETURNING id`;

    await page.goto(`/starter-story/formats/${source.id}`);
    const popup = page.getByRole("dialog", { name: "What's new" });
    await popup.getByRole("button", { name: "Got it" }).click({ timeout: 5_000 }).catch(() => {});

    // The page as people read it, before anything is opened.
    await expect(page.getByRole("button", { name: /Actions/ })).toBeVisible();
    if (process.env.E2E_SHOT) {
      await page.screenshot({ path: process.env.E2E_SHOT.replace(/\.png$/, "-page.png"), fullPage: true });
    }

    await page.getByRole("button", { name: /Actions/ }).click();
    await page.getByTestId("copy-format-to-brand").click();
    const dialog = page.getByTestId("copy-format-dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByTestId("copy-format-brand").selectOption(targetSlug);
    // The format's own brand is never offered.
    await expect(dialog.getByTestId("copy-format-brand").locator("option[value='starter-story']")).toHaveCount(0);
    await expect(dialog.getByTestId("copy-format-name")).toHaveValue(sourceName);

    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT });

    await dialog.getByTestId("copy-format-submit").click();
    await expect(page).toHaveURL(new RegExp(`/${targetSlug}/formats/[0-9a-f-]{36}`), { timeout: 15_000 });

    const [row] = await sql`
      SELECT instructions, view_threshold, is_clippable_format, clip_target_post_type,
             clip_template, clip_aspect_ratio
      FROM formats WHERE brand = ${targetSlug} AND name = ${sourceName}`;
    expect(row.instructions).toBe("Cut the best 30 seconds. Hook on screen.");
    expect(row.view_threshold).toBe(4000);
    expect(row.is_clippable_format).toBe(true);
    expect(row.clip_target_post_type).toBe("instagram_reel");
    expect(row.clip_template).toEqual(look);
    expect(row.clip_aspect_ratio).toBe("9:16");
    expect(marks).toContain("formats:copy:page-open");
    expect(marks).toContain("formats:copy:create:page");
    expect(errs).toEqual([]);
  } finally {
    await sql`DELETE FROM formats WHERE (brand = 'starter-story' OR brand = ${targetSlug}) AND name = ${sourceName}`;
    await sql`DELETE FROM brands WHERE slug = ${targetSlug}`.catch(() => {});
    await sql.end();
  }
});
