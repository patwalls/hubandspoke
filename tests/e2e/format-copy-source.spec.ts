import { test, expect } from "@playwright/test";
import postgres from "postgres";

// format-copy M3: a copied format remembers its source. Its page says
// "Copied from <brand> · <format>", and when the source's Skill changes
// later, "Source updated" offers to pull just that part.
test("a copy shows its source, and pulls the source's later Skill change", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  const stamp = Date.now();
  const targetSlug = `e2e-src-${stamp}`;
  // Unique per run: specs run in parallel workers and the M1 spec also
  // stamps "E2E copy source <ms>" names (and deletes them by name).
  const name = `E2E pull from source ${stamp}-${Math.random().toString(36).slice(2, 8)}`;
  // Keys in a non-sorted order on purpose: jsonb stores them reordered, and
  // an unchanged look must not read as "source updated".
  const look = { version: 1, layers: [], background: "#123456", video: { yPct: 50, fit: "contain", panXPct: 50, scalePct: 100, panYPct: 50, radiusPct: 0 } };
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
    await sql`INSERT INTO brands (slug, label) VALUES (${targetSlug}, ${"E2E Newer Brand"})`;
    const [source] = await sql`
      INSERT INTO formats (name, brand, instructions, is_clippable_format, clip_aspect_ratio, clip_template, clip_template_updated_at)
      VALUES (${name}, 'starter-story', 'Skill v1: cut the best 30 seconds.', true, '9:16', ${sql.json(look)}, now())
      RETURNING id`;

    // The copy, made the way both copy flows make it.
    await page.goto(`/starter-story/formats/${source.id}`);
    const created = await page.request.post("/api/formats", {
      data: { name, brand: targetSlug, instructions: "Skill v1: cut the best 30 seconds.", isClippableFormat: true, copyFromFormatId: source.id },
    });
    expect(created.status(), await created.text()).toBe(201);
    const copy = (await created.json()) as { id: string };

    // Fresh copy: says where it came from, nothing to pull.
    await page.goto(`/${targetSlug}/formats/${copy.id}`);
    const popup = page.getByRole("dialog", { name: "What's new" });
    await popup.getByRole("button", { name: "Got it" }).click({ timeout: 5_000 }).catch(() => {});
    await expect(page.getByTestId("format-copy-source-link")).toHaveText(`Starter Story · ${name}`);
    await expect(page.getByTestId("format-copy-source-updated")).toHaveCount(0);

    // The source's Skill improves.
    await sql`UPDATE formats SET instructions = 'Skill v2: cut the best 20 seconds, hook first.' WHERE id = ${source.id}`;
    await page.reload();
    const banner = page.getByTestId("format-copy-source-updated");
    await expect(banner).toBeVisible();
    await expect(banner).toContainText("Skill");
    await expect(banner).not.toContainText("Clip look"); // unchanged look isn't offered
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT, fullPage: true });

    await page.getByTestId("format-copy-pull-skill").click();
    await expect(banner).toHaveCount(0);
    await expect(page.getByText("Skill v2: cut the best 20 seconds, hook first.").first()).toBeVisible();
    const [row] = await sql`SELECT instructions, copied_from_format_id FROM formats WHERE id = ${copy.id}`;
    expect(row.instructions).toBe("Skill v2: cut the best 20 seconds, hook first.");
    expect(row.copied_from_format_id).toBe(source.id);

    // Stays pulled on a fresh load.
    await page.reload();
    await expect(page.getByTestId("format-copy-source-link")).toBeVisible();
    await expect(page.getByTestId("format-copy-source-updated")).toHaveCount(0);
    expect(marks).toContain("formats:copy:source-updated:view");
    expect(marks).toContain("formats:copy:pull");
    expect(errs).toEqual([]);
  } finally {
    await sql`DELETE FROM formats WHERE brand = ${targetSlug} AND name = ${name}`;
    await sql`DELETE FROM formats WHERE brand = 'starter-story' AND name = ${name}`;
    await sql`DELETE FROM brands WHERE slug = ${targetSlug}`.catch(() => {});
    await sql.end();
  }
});
