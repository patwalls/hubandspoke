import { test, expect, type Page } from "@playwright/test";
import postgres from "postgres";

// In Production: clicking a status group's header folds it to that one line
// (name + count) and it stays folded on this browser after a reload, so each
// person's list opens on the part that is their job. Unfolding brings the
// rows back. Keys (j/k) only walk rows that are on screen.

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

test("a folded status group stays folded and its rows step aside", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  const tag = `E2E Fold ${Date.now()}`;
  const ids: string[] = [];
  try {
    const a1 = await makePost(page, `${tag} assigned one`);
    const a2 = await makePost(page, `${tag} assigned two`);
    const ready = await makePost(page, `${tag} ready`);
    ids.push(a1, a2, ready);
    await sql`UPDATE production_items SET status = 'Assigned' WHERE id IN ${sql([a1, a2])}`;
    await sql`UPDATE production_items SET status = 'Ready To Publish' WHERE id = ${ready}`;
    // One more write through the app so the report cache is dropped after the
    // rows above changed underneath it.
    ids.push(await makePost(page, `E2E cache bust ${Date.now()}`));

    await page.goto(`/starter-story/production?q=${encodeURIComponent(tag)}`);
    const popup = page.getByRole("dialog", { name: "What's new" });
    await popup.getByRole("button", { name: "Got it" }).click({ timeout: 15_000 }).catch(() => {});
    await expect(popup).toBeHidden();

    const rows = page.locator("[data-production-row]");
    await expect(rows).toHaveCount(3);
    const assignedHeader = page.locator('[data-testid="fold-group"][data-status="Assigned"]');
    await expect(assignedHeader).toHaveAttribute("aria-expanded", "true");

    // Fold Assigned: its rows go, its header (with the count) stays.
    await assignedHeader.click();
    await expect(assignedHeader).toHaveAttribute("aria-expanded", "false");
    await expect(assignedHeader).toContainText("Assigned");
    await expect(assignedHeader).toContainText("2");
    await expect(rows).toHaveCount(1);
    await expect(page.locator(`[data-production-row="${ready}"]`)).toBeVisible();

    // Still folded after a reload (this browser remembers it for this brand).
    await page.reload();
    await expect(page.locator(`[data-production-row="${ready}"]`)).toBeVisible();
    await expect(assignedHeader).toHaveAttribute("aria-expanded", "false");
    await expect(rows).toHaveCount(1);

    // j lands on the only row on screen, not on a folded one.
    await page.locator("body").click({ position: { x: 5, y: 5 } });
    await page.keyboard.press("j");
    await expect(page.locator(`[data-production-row="${ready}"]`)).toHaveAttribute("data-focused", "");

    // Full page in its default state with one group folded — calm, one line.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT, fullPage: true });

    // Unfold: the rows come back.
    await assignedHeader.click();
    await expect(assignedHeader).toHaveAttribute("aria-expanded", "true");
    await expect(rows).toHaveCount(3);
  } finally {
    await page.evaluate(() => window.localStorage.removeItem("hs:production-folded")).catch(() => {});
    if (ids.length) await sql`DELETE FROM production_items WHERE id IN ${sql(ids)}`;
    await sql.end();
  }
});
