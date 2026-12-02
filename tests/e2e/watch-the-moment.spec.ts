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

test("a clip idea's moment plays from the queue row and stops at its end", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  try {
    const stamp = Date.now();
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
    await sql.end();
  }
});
