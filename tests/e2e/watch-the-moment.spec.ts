import { test, expect } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import postgres from "postgres";

// Watch the moment: the ▶ on a clip-idea queue row plays just the idea's span
// of the long video (with its words) in a popover, and stops at its end —
// choosing an idea no longer needs the editor. The e2e DB has no archived
// videos or S3, so the idea is seeded straight into the DB and the preview
// API is served from the test with a small local video.

test.use({ viewport: { width: 1600, height: 1000 } });
test.setTimeout(120_000);

const VIDEO = path.join(__dirname, "fixtures", "moment-40s.webm");

// Seeded ideas leave the queue afterwards: specs that count the queue's clip
// ideas (clip-editor-next-idea's "2 of 3") share this DB.
async function clearSeeded(sql: postgres.Sql, stamp: number) {
  await sql`UPDATE clip_ideas SET status = 'killed' WHERE hook LIKE ${`% ${stamp}`}`;
  await sql`UPDATE production_items SET status = 'Killed' WHERE title LIKE ${`% ${stamp}`}`;
}

test("a clip idea's moment plays from the queue row and stops at its end", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  const stamp = Date.now();
  try {
    const editorUserId = (await (await page.request.get("/api/auth/session")).json())?.user?.id;
    expect(editorUserId).toBeTruthy();
    const pillar = await page.request.post("/api/production-items", {
      data: { title: `E2E pillar ${stamp}`, platform: ["youtube_long"], postType: "youtube_long", publishedDate: "2026-10-20", brand: "starter-story", editorUserId },
    });
    expect(pillar.ok(), await pillar.text()).toBeTruthy();
    const pillarId = (await pillar.json()).id as string;
    const title = `She quit Meta for a $30K/month app ${stamp}`;
    const item = await page.request.post("/api/production-items", {
      data: { title, platform: ["tiktok"], postType: "tiktok", publishedDate: "2026-10-20", brand: "starter-story", editorUserId },
    });
    expect(item.ok(), await item.text()).toBeTruthy();
    const itemId = (await item.json()).id as string;
    const [idea] = await sql`
      INSERT INTO clip_ideas (source_production_item_id, batch_id, start_sec, end_sec, hook, angle, rationale, generated_by, target_format)
      VALUES (${pillarId}, gen_random_uuid(), 10, 13, ${title}, 'e2e', 'e2e', 'e2e', 'Repackage Section w/ Hook')
      RETURNING id`;
    await sql`
      UPDATE production_items SET status = 'Idea', source_clip_idea_id = ${idea.id}, pillar_content_item_id = ${pillarId},
        format = 'Repackage Section w/ Hook'
      WHERE id = ${itemId}`;

    // Served with byte ranges, as S3 does, so the player can seek to the moment.
    const bytes = fs.readFileSync(VIDEO);
    await page.route("**/e2e-moment.webm", (route) => {
      const m = /bytes=(\d+)-(\d*)/.exec(route.request().headers()["range"] ?? "");
      if (!m) return route.fulfill({ body: bytes, contentType: "video/webm", headers: { "Accept-Ranges": "bytes" } });
      const start = Number(m[1]);
      const end = m[2] ? Math.min(Number(m[2]), bytes.length - 1) : bytes.length - 1;
      return route.fulfill({
        status: 206,
        body: bytes.subarray(start, end + 1),
        contentType: "video/webm",
        headers: { "Accept-Ranges": "bytes", "Content-Range": `bytes ${start}-${end}/${bytes.length}` },
      });
    });
    await page.route(/\/api\/clip-ideas\/[^/]+\/preview$/, (route) =>
      route.fulfill({
        json: {
          startSec: 10,
          endSec: 13,
          hookSegments: [],
          videoUrl: "/e2e-moment.webm",
          videoContentType: "video/webm",
          segments: [
            { startSec: 9.5, endSec: 11.5, text: "I was making good money at Meta,", speaker: null },
            { startSec: 11.5, endSec: 13.2, text: "but I wanted to build something of my own.", speaker: null },
          ],
          introSegments: [],
        },
      }),
    );
    const marks: string[] = [];
    page.on("request", (r) => {
      if (r.url().endsWith("/api/usage") && r.method() === "POST") marks.push(r.postData() ?? "");
    });

    await page.goto("/starter-story/queue");
    await page.getByRole("dialog", { name: "What's new" }).getByRole("button", { name: "Got it" }).click({ timeout: 15_000 }).catch(() => {});
    const row = page.locator("tbody tr", { hasText: title });
    await expect(row).toBeVisible({ timeout: 30_000 });
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT.replace(/\.png$/, "-before.png") });

    await row.getByRole("button", { name: "Watch the moment" }).click();
    const pop = page.getByLabel("Clip idea moment");
    await expect(pop.getByText("0:10–0:13 · 3 s")).toBeVisible({ timeout: 15_000 });
    await expect(pop.getByText(/I was making good money at Meta/)).toBeVisible();
    const video = pop.locator("video");
    await expect(video).toBeVisible();
    // Headless Chromium may refuse autoplay; a person presses play the same way.
    await video.evaluate((v: HTMLVideoElement) => { v.muted = true; return v.play().catch(() => {}); });

    // It starts at the idea's start and pauses at its end (10 s → 13 s of a 40 s video).
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 15_000 }).toBeGreaterThanOrEqual(10);
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.paused && v.currentTime >= 13), { timeout: 15_000 }).toBe(true);
    const t = await video.evaluate((v: HTMLVideoElement) => v.currentTime);
    expect(t).toBeLessThan(14);
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT });
    expect(marks.some((m) => m.includes("queue:moment:open"))).toBe(true);

    // Open in editor hands over to the row's own clip dialog.
    await pop.getByRole("button", { name: "Open in editor" }).click();
    await expect(page.getByLabel("Clip idea moment")).toHaveCount(0);
    await expect(page.getByRole("dialog").first()).toBeVisible({ timeout: 15_000 });
    expect(marks.some((m) => m.includes("queue:moment:to-editor"))).toBe(true);
  } finally {
    await clearSeeded(sql, stamp);
    await sql.end();
  }
});

// M2 + M3: triage straight from the preview. ↓/↑ (J/K) walk to the next row's
// moment, Enter opens the editor, Skip kills the idea in one click and moves
// on, and the toast's Undo brings it back.
test("walk the queue's moments with the keyboard, skip one, and undo the skip", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  const stamp = Date.now();
  try {
    const editorUserId = (await (await page.request.get("/api/auth/session")).json())?.user?.id;
    expect(editorUserId).toBeTruthy();
    const pillar = await page.request.post("/api/production-items", {
      data: { title: `E2E pillar ${stamp}`, platform: ["youtube_long"], postType: "youtube_long", publishedDate: "2026-10-21", brand: "starter-story", editorUserId },
    });
    expect(pillar.ok(), await pillar.text()).toBeTruthy();
    const pillarId = (await pillar.json()).id as string;
    const titles = [`Moment one ${stamp}`, `Moment two ${stamp}`];
    const ideaIds: string[] = [];
    for (const [i, title] of titles.entries()) {
      const item = await page.request.post("/api/production-items", {
        data: { title, platform: ["tiktok"], postType: "tiktok", publishedDate: "2026-10-21", brand: "starter-story", editorUserId },
      });
      expect(item.ok(), await item.text()).toBeTruthy();
      const [idea] = await sql`
        INSERT INTO clip_ideas (source_production_item_id, batch_id, start_sec, end_sec, hook, angle, rationale, generated_by, target_format)
        VALUES (${pillarId}, gen_random_uuid(), ${10 + i * 10}, ${14 + i * 10}, ${title}, 'e2e', 'e2e', 'e2e', 'Repackage Section w/ Hook')
        RETURNING id`;
      ideaIds.push(idea.id as string);
      await sql`
        UPDATE production_items SET status = 'Idea', source_clip_idea_id = ${idea.id}, pillar_content_item_id = ${pillarId},
          format = 'Repackage Section w/ Hook'
        WHERE id = ${(await item.json()).id}`;
    }
    await page.route(/\/api\/clip-ideas\/[^/]+\/preview$/, (route) =>
      route.fulfill({
        json: { startSec: 10, endSec: 14, hookSegments: [], videoUrl: null, videoContentType: null, segments: [], introSegments: [] },
      }),
    );
    const marks: string[] = [];
    page.on("request", (r) => {
      if (r.url().endsWith("/api/usage") && r.method() === "POST") marks.push(r.postData() ?? "");
    });

    await page.goto("/starter-story/queue");
    await page.getByRole("dialog", { name: "What's new" }).getByRole("button", { name: "Got it" }).click({ timeout: 15_000 }).catch(() => {});
    const rows = titles.map((t) => page.locator("tbody tr", { hasText: t }));
    await expect(rows[0]).toBeVisible({ timeout: 30_000 });
    await expect(rows[1]).toBeVisible();
    // Same video, so the two sit next to each other; find which comes first.
    const order = await page.locator("tbody tr").evaluateAll(
      (trs, ts) => ts.map((t) => trs.findIndex((tr) => tr.textContent?.includes(t))),
      titles,
    );
    const [first, second] = order[0] < order[1] ? [0, 1] : [1, 0];
    expect(Math.abs(order[0] - order[1])).toBe(1);

    await rows[first].getByRole("button", { name: "Watch the moment" }).click();
    const pop = page.getByLabel("Clip idea moment");
    await expect(pop.getByText(titles[first])).toBeVisible({ timeout: 15_000 });
    await expect(pop.getByText(/ of \d+ · ↑↓ · ↵/)).toBeVisible();
    // Focus starts on Open in editor, never on Skip (Enter must not kill).
    await expect(pop.getByRole("button", { name: "Open in editor" })).toBeFocused();

    // J / ↓ hands the preview to the next row; K / ↑ comes back.
    await page.keyboard.press("j");
    await expect(pop.getByText(titles[second])).toBeVisible();
    await expect(page.getByLabel("Clip idea moment")).toHaveCount(1);
    await page.keyboard.press("ArrowUp");
    await expect(pop.getByText(titles[first])).toBeVisible();
    await expect(page.getByLabel("Clip idea moment")).toHaveCount(1); // the one closing has gone
    expect(marks.some((m) => m.includes("queue:moment:nav"))).toBe(true);
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT.replace(/\.png$/, "-keys.png") });

    // Skip: the idea leaves the queue and the preview moves on to the next one.
    await pop.getByRole("button", { name: "Skip" }).click();
    await expect(page.getByText(`Skipped "${titles[first]}"`)).toBeVisible();
    await expect(rows[first]).toHaveCount(0, { timeout: 15_000 });
    await expect(pop.getByText(titles[second])).toBeVisible();
    await expect(page.getByLabel("Clip idea moment")).toHaveCount(1);
    const [killed] = await sql`SELECT status, kill_reason FROM clip_ideas WHERE id = ${ideaIds[first]}`;
    expect(killed).toMatchObject({ status: "killed", kill_reason: null });
    expect(marks.some((m) => m.includes("queue:moment:skip"))).toBe(true);
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT.replace(/\.png$/, "-skipped.png") });

    // Undo brings it back.
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(rows[first]).toBeVisible({ timeout: 15_000 });
    const [back] = await sql`SELECT status FROM clip_ideas WHERE id = ${ideaIds[first]}`;
    expect(back.status).toBe("suggested");

    // Enter opens the editor on the idea being watched.
    await rows[second].getByRole("button", { name: "Watch the moment" }).click();
    await expect(page.getByLabel("Clip idea moment").getByText(titles[second])).toBeVisible({ timeout: 15_000 });
    await page.getByLabel("Clip idea moment").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByLabel("Clip idea moment")).toHaveCount(0);
    await expect(page.getByRole("dialog").first()).toBeVisible({ timeout: 15_000 });
    expect(marks.some((m) => m.includes("queue:moment:to-editor"))).toBe(true);
  } finally {
    await clearSeeded(sql, stamp);
    await sql.end();
  }
});
