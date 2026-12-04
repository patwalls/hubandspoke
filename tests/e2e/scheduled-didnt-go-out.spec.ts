import { test, expect } from "@playwright/test";
import postgres from "postgres";

// A scheduled post the matcher gave up on ("Needs attention" on
// /[brand]/scheduled) can leave the list when it never went out: "Back to
// Ready" moves it to Ready To Publish, "Kill…" kills it with a reason. Before,
// the only action was "Mark published" with a live link.

test.use({ viewport: { width: 1600, height: 1000 } });

async function scheduledNeedingAttention(
  page: import("@playwright/test").Page,
  title: string,
): Promise<string> {
  const res = await page.request.post("/api/production-items", {
    data: {
      title,
      platform: ["tiktok"],
      postType: "tiktok",
      publishedDate: new Date().toISOString().slice(0, 10),
      brand: "starter-story",
    },
  });
  expect(res.ok(), await res.text()).toBeTruthy();
  const id = (await res.json()).id as string;
  // What the schedule-reconcile sweep leaves behind for an unmatched post.
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  try {
    await sql`UPDATE production_items
      SET status = 'Scheduled', published_date = NULL, scheduled_at = now() - interval '20 days',
          schedule_needs_attention_at = now() - interval '10 days'
      WHERE id = ${id}`;
  } finally {
    await sql.end();
  }
  return id;
}

test("a scheduled post that never went out goes back to Ready or gets killed", async ({ page }) => {
  const stamp = Date.now();
  const backTitle = `E2E never went out ${stamp}`;
  const killTitle = `E2E cancelled post ${stamp}`;
  const backId = await scheduledNeedingAttention(page, backTitle);
  const killId = await scheduledNeedingAttention(page, killTitle);

  await page.goto("/starter-story/scheduled");
  await page.waitForLoadState("networkidle");
  const popup = page.getByRole("dialog", { name: "What's new" });
  if (await popup.isVisible()) {
    await popup.getByRole("button", { name: "Got it" }).click();
    await expect(popup).toBeHidden();
  }

  const backRow = page.locator("div.rounded-md.border", { hasText: backTitle });
  const killRow = page.locator("div.rounded-md.border", { hasText: killTitle });
  await expect(backRow).toBeVisible();
  await expect(killRow).toBeVisible();
  await expect(backRow.getByRole("button", { name: "Mark published" })).toBeVisible();
  if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT, fullPage: true });

  await backRow.getByRole("button", { name: "Back to Ready" }).click();
  await expect(page.getByText("Moved to Ready To Publish")).toBeVisible();
  await expect(backRow).toBeHidden();

  await killRow.getByRole("button", { name: "Kill…" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox").fill("It was cancelled on the platform");
  await dialog.getByRole("button", { name: /kill/i }).click();
  await expect(killRow).toBeHidden();

  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  try {
    const rows = await sql<{ id: string; status: string }[]>`
      SELECT id, status FROM production_items WHERE id IN (${backId}, ${killId})`;
    const status = Object.fromEntries(rows.map((r) => [r.id, r.status]));
    expect(status[backId]).toBe("Ready To Publish");
    expect(status[killId]).toBe("Killed");
  } finally {
    await sql.end();
  }
});
