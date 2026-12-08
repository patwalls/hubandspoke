import { test, expect, type Page } from "@playwright/test";
import postgres from "postgres";

// In Production: every status group shows its rows. The fold-a-group control
// (2026-12-01) was removed on 2026-12-08 after a week with no folds, so a
// browser that still holds the old `hs:production-folded` key sees every row,
// and j / k walk across groups.

async function makePost(page: Page, title: string): Promise<string> {
  const res = await page.request.post("/api/production-items", {
    data: {
      title,
      platform: ["linkedin"],
      postType: "linkedin",
      publishedDate: new Date().toISOString().slice(0, 10),
      brand: "starter-story",
    },
  });
  expect(res.ok(), await res.text()).toBeTruthy();
  return (await res.json()).id as string;
}

test("every status group shows its rows, even with an old fold remembered", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  const tag = `E2E Groups ${Date.now()}`;
  const ids: string[] = [];
  try {
    const a1 = await makePost(page, `${tag} assigned one`);
    const a2 = await makePost(page, `${tag} assigned two`);
    const ready = await makePost(page, `${tag} ready`);
    ids.push(a1, a2, ready);
    await sql`UPDATE production_items SET status = 'Assigned' WHERE id IN ${sql([a1, a2])}`;
    await sql`UPDATE production_items SET status = 'Ready To Publish' WHERE id = ${ready}`;
    // One more write through the app so the report cache drops the rows above.
    ids.push(await makePost(page, `E2E cache bust ${Date.now()}`));

    // A browser that folded Assigned before the control was removed.
    await page.goto("/starter-story/production");
    await page.evaluate(() =>
      window.localStorage.setItem(
        "hs:production-folded",
        JSON.stringify({ "starter-story": ["Assigned"] }),
      ),
    );

    await page.goto(`/starter-story/production?q=${encodeURIComponent(tag)}`);
    const popup = page.getByRole("dialog", { name: "What's new" });
    await popup.getByRole("button", { name: "Got it" }).click({ timeout: 15_000 }).catch(() => {});
    await expect(popup).toBeHidden();

    const rows = page.locator("[data-production-row]");
    await expect(rows).toHaveCount(3);
    await expect(page.locator('[data-testid="fold-group"]')).toHaveCount(0);

    // j / k walk from the Ready row into the Assigned group.
    await page.locator("body").click({ position: { x: 5, y: 5 } });
    await page.keyboard.press("j");
    await expect(rows.nth(0)).toHaveAttribute("data-focused", "");
    await page.keyboard.press("j");
    await expect(rows.nth(1)).toHaveAttribute("data-focused", "");

    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT, fullPage: true });
  } finally {
    await page.evaluate(() => window.localStorage.removeItem("hs:production-folded")).catch(() => {});
    if (ids.length) await sql`DELETE FROM production_items WHERE id IN ${sql(ids)}`;
    await sql.end();
  }
});
