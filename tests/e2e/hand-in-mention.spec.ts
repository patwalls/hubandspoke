import { test, expect } from "@playwright/test";
import postgres from "postgres";
import { createDefaultDoc } from "../../src/lib/clip-editor/doc";

// People hand a post in by moving it to Review from the status menu, then
// writing a note that opens with the same @mention every time. After the move
// the comment box starts with "@<who you named last time on this brand> ",
// caret after it: type the rest (or nothing) and post.
test("a move to Review starts the note with who you usually hand in to", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  try {
    const stamp = Date.now();
    const session = await (await page.request.get("/api/auth/session")).json();
    const me = session?.user?.id as string;
    expect(me).toBeTruthy();

    const [reviewer] = await sql<{ id: string }[]>`
      INSERT INTO users (email, name) VALUES (${`reviewer-him-${stamp}@local.test`}, 'Rita Reviewer')
      RETURNING id`;

    const create = async (title: string, status: string) => {
      const res = await page.request.post("/api/production-items", {
        data: {
          title,
          platform: ["tiktok"],
          postType: "tiktok",
          publishedDate: new Date().toISOString().slice(0, 10),
          brand: "starter-story",
          editorUserId: me,
        },
      });
      expect(res.ok(), await res.text()).toBeTruthy();
      const id = (await res.json()).id as string;
      await sql`UPDATE production_items SET status = ${status} WHERE id = ${id}`;
      return id;
    };

    // Yesterday's hand-in: my move to Review, my note naming Rita 20 s later.
    const pastId = await create(`E2E hand-in past ${stamp}`, "Published");
    await sql`
      INSERT INTO content_events (content_item_id, user_id, event_type, payload, created_at)
      VALUES (${pastId}, ${me}, 'status_change',
        ${sql.json({ type: "status_change", from: "Assigned", to: "Review" })}, now() - interval '1 day')`;
    await sql`
      INSERT INTO content_comments (content_item_id, user_id, body, created_at)
      VALUES (${pastId}, ${me},
        ${`<p><span class="mention" data-type="mention" data-id="${reviewer.id}" data-label="Rita Reviewer">@Rita Reviewer</span> Review &amp; publish.</p>`},
        now() - interval '1 day' + interval '20 seconds')`;

    const mineId = await create(`E2E hand-in mine ${stamp}`, "Assigned");

    await page.goto(`/starter-story/content/${mineId}`);
    await page.waitForLoadState("networkidle");
    const popup = page.getByRole("dialog", { name: "What's new" });
    if (await popup.isVisible()) {
      await popup.getByRole("button", { name: "Got it" }).click();
      await expect(popup).toBeHidden();
    }

    const box = page.locator(".ProseMirror:visible").last();
    await expect(box).not.toContainText("@Rita");

    await page.getByRole("combobox", { name: "Status" }).click();
    await page.getByRole("option", { name: "Review", exact: true }).click();

    await expect(box).toContainText("@Rita Reviewer");
    await expect(box.locator('span[data-type="mention"]')).toHaveCount(1);
    await expect(box).toBeFocused();
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT, fullPage: true });

    // The caret sits after the mention: typing finishes the note.
    await page.keyboard.type("Review & publish.");
    const posted = page.waitForResponse(
      (r) => r.url().endsWith(`/api/production-items/${mineId}/comments`) && r.request().method() === "POST",
    );
    await page.keyboard.press("ControlOrMeta+Enter");
    expect((await posted).status()).toBe(201);

    const comments = await sql<{ body: string }[]>`
      SELECT body FROM content_comments WHERE content_item_id = ${mineId}`;
    expect(comments).toHaveLength(1);
    expect(comments[0].body).toContain(`data-id="${reviewer.id}"`);
    expect(comments[0].body).toContain("Review &amp; publish.");
  } finally {
    await sql.end();
  }
});

// The header's "Send to review → <name>" button hands it in the same way: the
// box starts with "@<the person you just sent it to> ", focused.
test("the Send to review button starts the note with who you sent it to", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  try {
    const stamp = Date.now();
    const session = await (await page.request.get("/api/auth/session")).json();
    const me = session?.user?.id as string;
    expect(me).toBeTruthy();

    const [reviewer] = await sql<{ id: string }[]>`
      INSERT INTO users (email, name) VALUES (${`reviewer-btn-${stamp}@local.test`}, 'Rhea Button')
      RETURNING id`;
    const create = async (title: string, status: string) => {
      const res = await page.request.post("/api/production-items", {
        data: {
          title,
          platform: ["tiktok"],
          postType: "tiktok",
          publishedDate: new Date().toISOString().slice(0, 10),
          brand: "starter-story",
          editorUserId: me,
        },
      });
      expect(res.ok(), await res.text()).toBeTruthy();
      const id = (await res.json()).id as string;
      await sql`UPDATE production_items SET status = ${status} WHERE id = ${id}`;
      return id;
    };

    // Rhea approved a starter-story post → she's the brand's reviewer, and the
    // button offers her. No hand-in notes of mine anywhere.
    const pastId = await create(`E2E button past ${stamp}`, "Published");
    await sql`
      INSERT INTO content_events (content_item_id, user_id, event_type, payload, created_at)
      VALUES (${pastId}, ${reviewer.id}, 'status_change',
        ${sql.json({ type: "status_change", from: "Review", to: "Ready To Publish" })}, now() - interval '1 minute')`;
    const mineId = await create(`E2E button mine ${stamp}`, "Assigned");

    await page.goto(`/starter-story/content/${mineId}`);
    await page.waitForLoadState("networkidle");
    const popup = page.getByRole("dialog", { name: "What's new" });
    if (await popup.isVisible()) {
      await popup.getByRole("button", { name: "Got it" }).click();
      await expect(popup).toBeHidden();
    }

    const box = page.locator(".ProseMirror:visible").last();
    await expect(box).not.toContainText("@Rhea");
    const send = page.getByRole("button", { name: "Send to review → Rhea" });
    await expect(send).toBeVisible();
    await send.click();
    await expect(send).toBeHidden();

    await expect(box).toContainText("@Rhea Button");
    await expect(box.locator('span[data-type="mention"]')).toHaveCount(1);
    await expect(box).toBeFocused();
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT, fullPage: true });

    const [row] = await sql<{ status: string; editor_user_id: string }[]>`
      SELECT status, editor_user_id FROM production_items WHERE id = ${mineId}`;
    expect(row.status).toBe("Review");
    expect(row.editor_user_id).toBe(reviewer.id);
  } finally {
    await sql.end();
  }
});

// Someone who writes the same words on every hand-in ("Review & publish." +
// a Studio link) gets those words too, caret after them where the link goes.
test("a move to Review also starts with the words you write every time", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  try {
    const stamp = Date.now();
    const session = await (await page.request.get("/api/auth/session")).json();
    const me = session?.user?.id as string;
    expect(me).toBeTruthy();

    const [reviewer] = await sql<{ id: string }[]>`
      INSERT INTO users (email, name) VALUES (${`reviewer-usual-${stamp}@local.test`}, 'Uma Usual')
      RETURNING id`;
    const create = async (title: string, status: string) => {
      const res = await page.request.post("/api/production-items", {
        data: {
          title,
          platform: ["tiktok"],
          postType: "tiktok",
          publishedDate: new Date().toISOString().slice(0, 10),
          brand: "starter-story",
          editorUserId: me,
        },
      });
      expect(res.ok(), await res.text()).toBeTruthy();
      const id = (await res.json()).id as string;
      await sql`UPDATE production_items SET status = ${status} WHERE id = ${id}`;
      return id;
    };

    // Three hand-ins, same words, a different Studio link each time. Dated a
    // minute ahead so they are this user's newest hand-in notes: the first
    // test in this file posts one naming someone else in the same DB.
    for (const n of [1, 2, 3]) {
      const pastId = await create(`E2E usual past ${n} ${stamp}`, "Published");
      const link = `https://studio.youtube.com/video/vid${n}${stamp}/edit`;
      await sql`
        INSERT INTO content_events (content_item_id, user_id, event_type, payload, created_at)
        VALUES (${pastId}, ${me}, 'status_change',
          ${sql.json({ type: "status_change", from: "Assigned", to: "Review" })}, now() + make_interval(secs => ${60 - n * 10}))`;
      await sql`
        INSERT INTO content_comments (content_item_id, user_id, body, created_at)
        VALUES (${pastId}, ${me},
          ${`<p><span class="mention" data-type="mention" data-id="${reviewer.id}" data-label="Uma Usual">@Uma Usual</span> Review &amp; publish. <a href="${link}">${link}</a></p>`},
          now() + make_interval(secs => ${60 - n * 10 + 2}))`;
    }

    const mineId = await create(`E2E usual mine ${stamp}`, "Assigned");
    await page.goto(`/starter-story/content/${mineId}`);
    await page.waitForLoadState("networkidle");
    const popup = page.getByRole("dialog", { name: "What's new" });
    if (await popup.isVisible()) {
      await popup.getByRole("button", { name: "Got it" }).click();
      await expect(popup).toBeHidden();
    }

    const box = page.locator(".ProseMirror:visible").last();
    await page.getByRole("combobox", { name: "Status" }).click();
    await page.getByRole("option", { name: "Review", exact: true }).click();

    await expect(box).toContainText("@Uma Usual");
    await expect(box).toContainText("Review & publish.");
    await expect(box).not.toContainText("studio.youtube.com");
    await expect(box).toBeFocused();
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT, fullPage: true });

    // The caret is after the words: the link pastes straight in.
    await page.keyboard.type("https://studio.youtube.com/video/new/edit");
    const posted = page.waitForResponse(
      (r) => r.url().endsWith(`/api/production-items/${mineId}/comments`) && r.request().method() === "POST",
    );
    await page.keyboard.press("ControlOrMeta+Enter");
    expect((await posted).status()).toBe(201);
    const [c] = await sql<{ body: string }[]>`SELECT body FROM content_comments WHERE content_item_id = ${mineId}`;
    expect(c.body).toContain(`data-id="${reviewer.id}"`);
    // The space after the words survived: the link doesn't stick to them.
    expect(c.body).toMatch(/Review &amp; publish\.(\s|&nbsp;|\u00a0)+(<a [^>]*>)?https:\/\/studio\.youtube\.com\/video\/new\/edit/);
  } finally {
    await sql.end();
  }
});

// clip-cover M2: an editor who picked the reel's cover in the clip editor
// used to say so by hand in the hand-in note ("the screen grab at around :02
// for the cover"). The note now says "Cover: 0:02." for them.
test("a clip with a picked cover hands in with where the cover is", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  try {
    const stamp = Date.now();
    const session = await (await page.request.get("/api/auth/session")).json();
    const me = session?.user?.id as string;
    expect(me).toBeTruthy();

    const [reviewer] = await sql<{ id: string }[]>`
      INSERT INTO users (email, name) VALUES (${`reviewer-cover-${stamp}@local.test`}, 'Cora Cover')
      RETURNING id`;
    const create = async (title: string, status: string) => {
      const res = await page.request.post("/api/production-items", {
        data: {
          title,
          platform: ["instagram"],
          postType: "instagram_reel",
          publishedDate: new Date().toISOString().slice(0, 10),
          brand: "starter-story",
          editorUserId: me,
        },
      });
      expect(res.ok(), await res.text()).toBeTruthy();
      const id = (await res.json()).id as string;
      await sql`UPDATE production_items SET status = ${status} WHERE id = ${id}`;
      return id;
    };

    // My last hand-in on this brand named Cora (dated ahead so it is my newest).
    const pastId = await create(`E2E cover past ${stamp}`, "Published");
    await sql`
      INSERT INTO content_events (content_item_id, user_id, event_type, payload, created_at)
      VALUES (${pastId}, ${me}, 'status_change',
        ${sql.json({ type: "status_change", from: "Assigned", to: "Review" })}, now() + interval '2 minutes')`;
    await sql`
      INSERT INTO content_comments (content_item_id, user_id, body, created_at)
      VALUES (${pastId}, ${me},
        ${`<p><span class="mention" data-type="mention" data-id="${reviewer.id}" data-label="Cora Cover">@Cora Cover</span> ok</p>`},
        now() + interval '2 minutes' + interval '5 seconds')`;

    // The reel I cut in the clip editor, cover picked 2 s into the clip.
    const pillarId = await create(`E2E cover pillar ${stamp}`, "Published");
    const mineId = await create(`E2E cover mine ${stamp}`, "Assigned");
    const doc = createDefaultDoc({ startSec: 10, endSec: 26, hook: "Hook" });
    doc.cover = { sectionId: doc.sections[0].id, sourceSec: 12 };
    const [idea] = await sql<{ id: string }[]>`
      INSERT INTO clip_ideas (source_production_item_id, batch_id, start_sec, end_sec, hook, angle, rationale, generated_by)
      VALUES (${pillarId}, gen_random_uuid(), 10, 26, 'Hook', '', '', 'e2e') RETURNING id`;
    const [edit] = await sql<{ id: string }[]>`
      INSERT INTO clip_edits (clip_idea_id, doc) VALUES (${idea.id}, ${sql.json(doc as never)}) RETURNING id`;
    await sql`
      INSERT INTO clip_renders (clip_edit_id, production_item_id, doc, status, progress)
      VALUES (${edit.id}, ${mineId}, ${sql.json(doc as never)}, 'done', 100)`;

    await page.goto(`/starter-story/content/${mineId}`);
    await page.waitForLoadState("networkidle");
    const popup = page.getByRole("dialog", { name: "What's new" });
    if (await popup.isVisible()) {
      await popup.getByRole("button", { name: "Got it" }).click();
      await expect(popup).toBeHidden();
    }

    const box = page.locator(".ProseMirror:visible").last();
    await page.getByRole("combobox", { name: "Status" }).click();
    await page.getByRole("option", { name: "Review", exact: true }).click();

    await expect(box).toContainText("@Cora Cover");
    await expect(box).toContainText("Cover: 0:02.");
    await expect(box).toBeFocused();
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT, fullPage: true });
  } finally {
    await sql.end();
  }
});
