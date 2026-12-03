import { test, expect } from "@playwright/test";
import postgres from "postgres";

// The one-question product-market-fit pop-up ("How would you feel if you
// could no longer use Hub & Spoke?") and its totals on /pmf.
const EMAIL = process.env.E2E_TEST_USER_EMAIL!;

test("the survey pop-up saves an answer, and closing it never clears one", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  const mine = () => sql<{ answer: string | null; dismiss_count: number }[]>`
    SELECT r.answer, r.dismiss_count FROM pmf_survey_responses r
    JOIN users u ON u.id = r.user_id WHERE lower(u.email) = ${EMAIL.toLowerCase()}`;
  const clear = () => sql`
    DELETE FROM pmf_survey_responses WHERE user_id IN (SELECT id FROM users WHERE lower(email) = ${EMAIL.toLowerCase()})`;
  await clear();
  try {
    // The test account is never asked on its own: every other spec depends on
    // no dialog sitting over the page.
    await page.goto("/pmf");
    await expect(page.getByRole("heading", { name: "Analytics", level: 1 })).toBeVisible();
    await expect(page.getByTestId("pmf-survey")).toHaveCount(0);

    // The preview link opens it for anyone.
    await page.getByRole("link", { name: "See the pop-up" }).click();
    const dialog = page.getByTestId("pmf-survey");
    await expect(dialog).toContainText("How would you feel if you could no longer use Hub & Spoke?");
    // No answer starts focused: a stray Enter must not cast a vote.
    for (const name of ["Very disappointed", "Somewhat disappointed", "Not disappointed"]) {
      await expect(dialog.getByRole("button", { name })).not.toBeFocused();
    }
    await page.keyboard.press("Enter");
    await expect(dialog).not.toContainText("Thank you");
    await expect(dialog.getByRole("button", { name: "Somewhat disappointed" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Not disappointed" })).toBeVisible();
    await dialog.getByRole("button", { name: "Very disappointed" }).click();
    await expect(dialog).toContainText("Thank you");
    await expect.poll(async () => (await mine())[0]?.answer).toBe("very");

    // Closing a pop-up later (a second tab, say) snoozes; it must not wipe the answer.
    const res = await page.request.post("/api/pmf-survey", { data: { dismiss: true } });
    expect(res.ok()).toBe(true);
    expect((await mine())[0]).toMatchObject({ answer: "very", dismiss_count: 1 });

    // Anything else is refused.
    expect((await page.request.post("/api/pmf-survey", { data: { answer: "maybe" } })).status()).toBe(400);
  } finally {
    await clear();
    await sql.end();
  }
});

test("/pmf shows the survey as totals", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  const tag = `pmf-survey-${Date.now()}`;
  const ids: string[] = [];
  try {
    const before = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pmf_survey_responses r JOIN users u ON u.id = r.user_id
      WHERE r.answer IS NOT NULL AND u.deactivated_at IS NULL AND u.email NOT LIKE '%@local.test'`;
    for (const answer of ["very", "very", "very", "not", null]) {
      const [u] = await sql<{ id: string }[]>`
        INSERT INTO users (email, name, role) VALUES (${`${tag}-${ids.length}@example.test`}, ${`${tag} ${ids.length}`}, 'creator') RETURNING id`;
      ids.push(u.id);
      // Each opened a dashboard today, so they are "people who only look".
      await sql`INSERT INTO usage_events (user_id, kind, screen, brand) VALUES (${u.id}, 'view', '/[brand]', 'starter-story')`;
      await sql`INSERT INTO pmf_survey_responses (user_id, round, answer, answered_at, dismissed_at, dismiss_count)
        VALUES (${u.id}, '2026-12', ${answer}, ${answer ? new Date() : null}, ${answer ? null : new Date()}, ${answer ? 0 : 1})`;
    }

    await page.goto("/pmf");
    const results = page.getByTestId("pmf-survey-results");
    const answered = before[0].n + 4;
    await expect(results).toContainText(new RegExp(`${answered} of \\d+ accounts answered`));
    await expect(results).toContainText("closed it without answering");
    await expect(page.getByTestId("pmf-survey-share")).toHaveText(/^\d+%$/);
    // Totals only: nobody's name is in the survey section.
    await expect(results).not.toContainText(tag);
    if (before[0].n === 0) {
      await expect(page.getByTestId("pmf-survey-share")).toHaveText("75%");
      await expect(results).toContainText("3 of 4 very disappointed");
    }
  } finally {
    if (ids.length) await sql`DELETE FROM users WHERE id IN ${sql(ids)}`;
    await sql.end();
  }
});
