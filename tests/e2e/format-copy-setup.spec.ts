import { test, expect } from "@playwright/test";
import postgres from "postgres";

// Add format → "Copy a proven one" used to copy only the name and the Skill;
// the clip look / design template / view threshold had to be rebuilt by
// flipping through the source brand's format pages. Now the picked row says
// what comes along, and the new format gets it. The e2e DB has one brand, so
// the library list is stubbed to offer a format seeded here (the server
// accepts any enabled brand's format as the source).
test("copying a proven format brings its clip look and view threshold", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  const stamp = Date.now();
  const sourceName = `E2E copy source ${stamp}`;
  const name = `E2E copied reel ${stamp}`;
  const look = { e2e: "look", stamp };
  const marks: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/usage") && r.method() === "POST") {
      const s = (r.postDataJSON() as { mark?: string } | null)?.mark;
      if (s) marks.push(s);
    }
  });
  try {
    const [source] = await sql`
      INSERT INTO formats (name, brand, instructions, view_threshold, is_clippable_format,
                           clip_target_post_type, clip_aspect_ratio, clip_template, clip_template_updated_at)
      VALUES (${sourceName}, 'starter-story', 'Cut the best 30 seconds. Hook on screen.', 4000, true,
              'instagram_reel', '9:16', ${sql.json(look)}, now())
      RETURNING id`;

    await page.route("**/api/format-library?**", (route) =>
      route.fulfill({
        json: [
          {
            id: source.id,
            name: "X Quotables",
            brand: "other-brand",
            brandLabel: "Other Brand",
            instructions: "Cut the best 30 seconds. Hook on screen.",
            parentFormatId: null,
            isClippableFormat: true,
            labelsAsOriginal: false,
            clipTargetPostType: "instagram_reel",
            clipAspectRatio: "9:16",
            viewThreshold: 4000,
            hasClipLook: true,
            hasDesignTemplate: false,
            hasNewsletterTemplate: false,
            postTypes: ["instagram_reel"],
            examples: [{ title: "The one tool every founder needs", views: 48000 }],
            provenStatus: { isProven: true, reason: "proven" },
          },
        ],
      }),
    );

    await page.goto("/starter-story/formats");
    const popup = page.getByRole("dialog", { name: "What's new" });
    await popup.getByRole("button", { name: "Got it" }).click({ timeout: 5_000 }).catch(() => {});

    await page.getByTestId("add-format").click();
    await page.getByTestId("add-format-instagram").click();
    await expect(page.getByTestId("add-format-type-instagram_clip")).toHaveAttribute("aria-pressed", "true");
    await page.getByTestId("add-format-start-library").click();
    await page.getByTestId("add-format-library").getByRole("button", { name: /X Quotables/ }).click();

    await expect(page.getByTestId("add-format-copy-brings")).toHaveText(
      "Copies its Skill, clip look and view threshold.",
    );
    await page.getByTestId("add-format-name").fill(name);
    const parent = page.getByTestId("add-format-parent");
    const firstPillar = await parent.locator("option").nth(1).getAttribute("value");
    await parent.selectOption(firstPillar!);
    const radios = page.getByTestId("add-format-account").locator("input[type=radio]");
    if ((await radios.count()) > 1) await radios.first().check();

    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT, fullPage: true });

    await page.getByTestId("add-format-create").click();
    await expect(page).toHaveURL(/\/starter-story\/formats\/[0-9a-f-]{36}/, { timeout: 15_000 });

    const [row] = await sql`
      SELECT instructions, view_threshold, clip_template, clip_aspect_ratio, clip_template_updated_at
      FROM formats WHERE brand = 'starter-story' AND name = ${name}`;
    expect(row.instructions).toBe("Cut the best 30 seconds. Hook on screen.");
    expect(row.view_threshold).toBe(4000);
    expect(row.clip_template).toEqual(look);
    expect(row.clip_aspect_ratio).toBe("9:16");
    expect(row.clip_template_updated_at).not.toBeNull();
    expect(marks).toContain("formats:copy:open");
    expect(marks).toContain("formats:copy:create");
  } finally {
    await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("add-format-draft:")).forEach((k) => localStorage.removeItem(k))).catch(() => {});
    await sql`DELETE FROM formats WHERE brand = 'starter-story' AND name IN (${name}, ${sourceName})`;
    await sql.end();
  }
});
