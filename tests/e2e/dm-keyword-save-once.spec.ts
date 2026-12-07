import { test, expect } from "@playwright/test";
import postgres from "postgres";

// Saving a DM keyword changes the post's keyword while the dialog is still
// open (the save awaits the post's update and the caption rewrite before
// closing). The dialog's
// "fetch on open" effect depended on the current keyword, so it ran again
// mid-save: the keyword list refetched, the dialog flashed back to "Loading…"
// and asked for the suggested destination a second time before it closed
// (prod usage showed two suggest-wait marks ~10 s apart per save). Opening
// the dialog once must load once.
test("saving a DM keyword loads the dialog once, not again mid-save", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  try {
    const stamp = Date.now();
    const res = await page.request.post("/api/production-items", {
      data: {
        title: `E2E keyword once ${stamp}`,
        platform: ["instagram_reel"],
        postType: "instagram_reel",
        publishedDate: new Date().toISOString().slice(0, 10),
        brand: "starter-story",
      },
    });
    expect(res.ok(), await res.text()).toBeTruthy();
    const id = (await res.json()).id as string;
    await sql`UPDATE production_items SET status = 'Ready To Publish', enrichment_completed_at = now() WHERE id = ${id}`;
    // A caption that names the old keyword: the save then also rewrites the
    // caption (a second network save) before the dialog closes, which is the
    // window the dialog used to reload in.
    const caption = `Built an app in a week ${stamp}.\n\n👇 Comment “SIDEHUSTLE” and I'll DM you the playbook.`;
    await sql`
      INSERT INTO content_drafts (production_item_id, version, is_current, content, field_schema_snapshot, generated_by)
      VALUES (${id}, 1, true, ${sql.json({ caption })}, ${sql.json({ version: 1, fields: [] })}, 'user')`;

    const link = (slug: string) => ({
      slug, destinationUrl: "https://starterstory.com/x", clicksCount: 0, lastClickedAt: null, tag: "dm",
      archived: false, createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-01T00:00:00Z", inUseCount: 0,
    });
    // The short-link service is external (no credentials in e2e): fake only it.
    let listLoads = 0;
    await page.route("**/api/short-links?**", (r) => {
      listLoads += 1;
      return r.fulfill({ json: { shortLinks: [link("sidehustle"), link("firstsale")] } });
    });
    await page.route(`**/api/production-items/${id}/suggested-dm-destination`, (r) => r.fulfill({ status: 404, json: { error: "none" } }));
    await page.route(`**/api/production-items/${id}/dm-keyword`, (r) => r.fulfill({ json: { ok: true } }));

    const popup = page.getByRole("dialog", { name: "What's new" });
    await page.addLocatorHandler(popup, async () => {
      await popup.getByRole("button", { name: "Got it" }).click();
    });
    await page.goto(`/starter-story/content/${id}`);
    await expect(page.getByText("SIDEHUSTLE", { exact: false }).first()).toBeVisible({ timeout: 15_000 });
    await page.getByTitle("ManyChat DM keyword for this post's auto-reply flow").click();
    await page.getByRole("button", { name: "+ Attach DM keyword" }).click();
    const dialog = page.getByRole("dialog", { name: "Attach DM keyword" });
    await dialog.getByRole("row", { name: /firstsale/ }).click();
    const atOpen = listLoads;

    const edit = page.getByRole("dialog", { name: /DM keyword: firstsale/ });
    await edit.getByPlaceholder("https://starterstory.com/…").fill("https://starterstory.com/firstsale");
    await edit.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("Caption now says FIRSTSALE")).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole("dialog", { name: /DM keyword/ })).toHaveCount(0, { timeout: 10_000 });
    await expect.poll(async () => {
      const [item] = await sql`SELECT short_link_slug FROM production_items WHERE id = ${id}`;
      return item?.short_link_slug;
    }).toBe("firstsale");
    // Give a stray mid-save reload time to land before counting.
    await page.waitForTimeout(1000);
    expect(listLoads, "the keyword list reloaded mid-save").toBe(atOpen);
    // And one open is one load (the dev server's double-run effects included).
    expect(atOpen).toBe(1);
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT, fullPage: false });
  } finally {
    await sql.end();
  }
});
