import { test, expect, type Page } from "@playwright/test";
import postgres from "postgres";

// Cross-posting to several channels where one needs an edit first (a Short to
// reformat): mark that channel "Needs an edit" in the picker and it is created
// as Assigned to its editor, while the other channels land in Ready To
// Publish. No trip to the new post to move it by hand.
function dismissWhatsNew(page: Page) {
  const popup = page.getByRole("dialog", { name: "What's new" });
  return page.addLocatorHandler(popup, async () => {
    await popup.getByRole("button", { name: "Got it" }).click();
  });
}

test("a channel marked 'Needs an edit' is created Assigned, the rest Ready To Publish", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  const stamp = Date.now();
  const tag = `E2E needs-edit ${stamp}`;
  try {
    const session = await (await page.request.get("/api/auth/session")).json();
    const meId = session?.user?.id as string;
    const meName = (session?.user?.name as string | undefined) ?? "";
    expect(meId).toBeTruthy();

    const account = async (platform: string) => {
      const [row] = await sql`
        INSERT INTO accounts (brand_id, platform, handle)
        SELECT id, ${platform}, ${`e2e_${platform}_${stamp}`} FROM brands WHERE slug = 'starter-story'
        RETURNING id`;
      return row.id as string;
    };
    const ig = await account("instagram");
    await account("youtube");
    await account("tiktok");

    const res = await page.request.post("/api/production-items", {
      data: {
        title: `${tag} source`,
        platform: ["instagram_reel"],
        postType: "instagram_reel",
        publishedDate: new Date().toISOString().slice(0, 10),
        brand: "starter-story",
        editorUserId: meId,
      },
    });
    expect(res.ok(), await res.text()).toBeTruthy();
    const sourceId = (await res.json()).id as string;
    await sql`
      UPDATE production_items
      SET status = 'Published', account_id = ${ig}, views = 5000,
          published_at = now() - interval '2 hours', enrichment_completed_at = now(),
          descript_composition_id = ${`e2e-${stamp}`}
      WHERE id = ${sourceId}`;

    await dismissWhatsNew(page);
    await page.goto(`/starter-story/content/${sourceId}?tab=cross-post`);

    const shortsRow = page.getByRole("checkbox", { name: new RegExp(`e2e_youtube_${stamp}.*Short`) });
    await expect(shortsRow).toBeVisible({ timeout: 20_000 });
    // The toggle only shows on a ticked channel.
    await expect(page.getByTestId("cross-post-needs-edit")).toHaveCount(0);
    await shortsRow.check();
    await page.getByRole("checkbox", { name: new RegExp(`e2e_tiktok_${stamp}`) }).check();
    await expect(page.getByTestId("cross-post-needs-edit")).toHaveCount(2);

    const shortsToggle = page
      .locator("label", { has: shortsRow })
      .getByTestId("cross-post-needs-edit");
    await shortsToggle.click();
    await expect(shortsToggle).toHaveText("✎ Needs an edit");
    await expect(shortsToggle).toHaveAttribute("aria-pressed", "true");
    // Clicking the toggle must not untick the channel.
    await expect(shortsRow).toBeChecked();

    const assignTo = page.getByText("Assign to", { exact: true }).locator("..");
    await assignTo.getByLabel("Assignee").click();
    const esc = (meName || "E2E").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    await page.getByRole("option", { name: new RegExp(esc) }).first().click();
    await page.getByRole("button", { name: "Cross-post 2 selected" }).click();
    await expect(page.getByText("Created 2 cross-posts.")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(/1 ready to publish · 1 sent to the editor \(Assigned\)/)).toBeVisible();

    await expect
      .poll(async () => {
        const rows = await sql`
          SELECT a.platform, p.status FROM production_items p JOIN accounts a ON a.id = p.account_id
           WHERE p.reposted_from_item_id = ${sourceId} AND p.source_type = 'cross_post'`;
        return Object.fromEntries(rows.map((r) => [r.platform, r.status]));
      }, { timeout: 20_000 })
      .toEqual({ youtube: "Assigned", tiktok: "Ready To Publish" });
  } finally {
    await sql`DELETE FROM production_items WHERE reposted_from_item_id IN (SELECT id FROM production_items WHERE title LIKE ${`${tag}%`})`;
    await sql`DELETE FROM production_items WHERE title LIKE ${`${tag}%`}`;
    await sql`DELETE FROM accounts WHERE handle LIKE ${`e2e_%_${stamp}`}`;
    await sql.end();
  }
});

// M2: a channel whose last five cross-posts all went to an editor first (the
// Shorts that get reformatted every time) starts "Needs an edit" the moment
// it's ticked; other channels don't. One click still turns it off.
test("a channel whose cross-posts always go to an editor starts 'Needs an edit'", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  const stamp = Date.now();
  const tag = `E2E needs-edit-learned ${stamp}`;
  try {
    const account = async (platform: string) => {
      const [row] = await sql`
        INSERT INTO accounts (brand_id, platform, handle)
        SELECT id, ${platform}, ${`e2e_${platform}_${stamp}`} FROM brands WHERE slug = 'starter-story'
        RETURNING id`;
      return row.id as string;
    };
    const ig = await account("instagram");
    const yt = await account("youtube");
    const tt = await account("tiktok");

    // History: the last five Shorts cross-posts went to an editor (created
    // Assigned, not handed in yet); the TikToks went straight out.
    for (let i = 1; i <= 5; i++) {
      await sql`
        INSERT INTO production_items (title, brand, account_id, post_type, source_type, status, created_at)
        VALUES (${`${tag} past short ${i}`}, 'starter-story', ${yt}, 'youtube_shorts', 'cross_post', 'Assigned',
                now() - (${i} * interval '1 hour'))`;
      await sql`
        INSERT INTO production_items (title, brand, account_id, post_type, source_type, status, created_at)
        VALUES (${`${tag} past tiktok ${i}`}, 'starter-story', ${tt}, 'tiktok', 'cross_post', 'Ready To Publish',
                now() - (${i} * interval '1 hour'))`;
    }

    const res = await page.request.post("/api/production-items", {
      data: {
        title: `${tag} source`,
        platform: ["instagram_reel"],
        postType: "instagram_reel",
        publishedDate: new Date().toISOString().slice(0, 10),
        brand: "starter-story",
      },
    });
    expect(res.ok(), await res.text()).toBeTruthy();
    const sourceId = (await res.json()).id as string;
    await sql`
      UPDATE production_items
      SET status = 'Published', account_id = ${ig}, views = 5000,
          published_at = now() - interval '2 hours', enrichment_completed_at = now(),
          descript_composition_id = ${`e2e-${stamp}`}
      WHERE id = ${sourceId}`;

    await dismissWhatsNew(page);
    const learned = page.waitForResponse((r) => r.url().includes("/api/cross-post-queue/usual-editors"));
    await page.goto(`/starter-story/content/${sourceId}?tab=cross-post`);
    const shortsRow = page.getByRole("checkbox", { name: new RegExp(`e2e_youtube_${stamp}.*Short`) });
    await expect(shortsRow).toBeVisible({ timeout: 20_000 });
    expect(((await (await learned).json()).needsEdit as string[])).toEqual([`${yt}:youtube_shorts`]);

    await shortsRow.check();
    const tiktokRow = page.getByRole("checkbox", { name: new RegExp(`e2e_tiktok_${stamp}`) });
    await tiktokRow.check();
    const shortsToggle = page.locator("label", { has: shortsRow }).getByTestId("cross-post-needs-edit");
    const tiktokToggle = page.locator("label", { has: tiktokRow }).getByTestId("cross-post-needs-edit");
    await expect(shortsToggle).toHaveAttribute("aria-pressed", "true");
    await expect(shortsToggle).toHaveText("✎ Needs an edit");
    await expect(tiktokToggle).toHaveAttribute("aria-pressed", "false");

    if (process.env.E2E_SHOT) {
      await page.waitForTimeout(400);
      await page.screenshot({ path: process.env.E2E_SHOT, fullPage: true });
    }

    // Still one click to turn off, and re-ticking brings the default back.
    await shortsToggle.click();
    await expect(shortsToggle).toHaveAttribute("aria-pressed", "false");
    await shortsRow.uncheck();
    await shortsRow.check();
    await expect(shortsToggle).toHaveAttribute("aria-pressed", "true");

    const meName = ((await (await page.request.get("/api/auth/session")).json())?.user?.name as string | undefined) ?? "";
    const assignTo = page.getByText("Assign to", { exact: true }).locator("..");
    await assignTo.getByLabel("Assignee").click();
    const esc = (meName || "E2E").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    await page.getByRole("option", { name: new RegExp(esc) }).first().click();
    await page.getByRole("button", { name: "Cross-post 2 selected" }).click();
    await expect(page.getByText("Created 2 cross-posts.")).toBeVisible({ timeout: 20_000 });
    await expect
      .poll(async () => {
        const rows = await sql`
          SELECT a.platform, p.status FROM production_items p JOIN accounts a ON a.id = p.account_id
           WHERE p.reposted_from_item_id = ${sourceId} AND p.source_type = 'cross_post'`;
        return Object.fromEntries(rows.map((r) => [r.platform, r.status]));
      }, { timeout: 20_000 })
      .toEqual({ youtube: "Assigned", tiktok: "Ready To Publish" });
  } finally {
    await sql`DELETE FROM production_items WHERE reposted_from_item_id IN (SELECT id FROM production_items WHERE title LIKE ${`${tag}%`})`;
    await sql`DELETE FROM production_items WHERE title LIKE ${`${tag}%`}`;
    await sql`DELETE FROM accounts WHERE handle LIKE ${`e2e_%_${stamp}`}`;
    await sql.end();
  }
});
