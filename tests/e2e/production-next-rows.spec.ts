import { test, expect } from "@playwright/test";
import postgres from "postgres";

// After a Publish the curator goes straight back to the production list (by
// habit, within a second) and scans it for the same post's next platform, so
// the rows the next card offered are marked "Next · <platform>" there too.
// This spec covers staying on the post after Publish; the dialog's
// "Then open next" box (publish-open-next.spec.ts) is turned off.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("hs:publish-open-next", "off"));
});

test("back on the production list after a Publish, the remaining cross-posts are marked Next", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  try {
    const stamp = Date.now();
    const session = await (await page.request.get("/api/auth/session")).json();
    const me = session?.user?.id;
    expect(me).toBeTruthy();
    await sql`UPDATE production_items SET status = 'Killed' WHERE editor_user_id = ${me} AND status IN ('Assigned', 'Ready To Publish', 'Review')`;
    const create = async (title: string) => {
      const res = await page.request.post("/api/production-items", {
        data: {
          title,
          platform: ["linkedin"],
          postType: "linkedin",
          publishedDate: new Date().toISOString().slice(0, 10),
          brand: "starter-story",
          editorUserId: me,
        },
      });
      expect(res.ok(), await res.text()).toBeTruthy();
      return (await res.json()).id as string;
    };
    const title = `E2E Business Breakdown ${stamp}`;
    const sourceId = await create(title);
    await sql`UPDATE production_items SET status = 'Published' WHERE id = ${sourceId}`;
    const crossPost = async (postType: string, age: string) => {
      const id = await create(title);
      await sql`UPDATE production_items SET status = 'Ready To Publish', source_type = 'cross_post', reposted_from_item_id = ${sourceId}, post_type = ${postType}, updated_at = now() - ${age}::interval WHERE id = ${id}`;
      return id;
    };
    const linkedinId = await crossPost("linkedin", "4 hours");
    await crossPost("threads", "3 hours");
    await crossPost("youtube_community", "2 hours");
    const facebookId = await crossPost("facebook_post", "1 hour");

    await page.goto(`/starter-story/content/${linkedinId}`);
    const popup = page.getByRole("dialog", { name: "What's new" });
    await popup.getByRole("button", { name: "Got it" }).click({ timeout: 15_000 }).catch(() => {});
    await expect(popup).toBeHidden();
    // The small link names the platform too.
    await expect(page.getByTestId("up-next")).toContainText("Threads ·");

    await page.getByRole("button", { name: "Publish or Schedule" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Publish or Schedule" });
    await dialog.locator("#publish-link").fill(`https://www.linkedin.com/feed/update/e2e-${stamp}`);
    await dialog.getByRole("button", { name: "Publish", exact: true }).click();
    await expect(dialog).toBeHidden();

    await expect(page.getByTestId("up-next-card")).toContainText("Still to post (3)");

    await page.goto("/starter-story/production");
    const rows = page.getByTestId("production-next-row");
    await expect(rows).toHaveCount(3);
    await expect(rows.filter({ hasText: "Next · Threads" })).toHaveCount(1);
    await expect(rows.filter({ hasText: "Next · Facebook" })).toHaveCount(1);
    await rows.filter({ hasText: "Next · Facebook" }).scrollIntoViewIfNeeded();
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT });

    await rows.filter({ hasText: "Next · Facebook" }).getByRole("link", { name: title }).click();
    await expect(page).toHaveURL(new RegExp(`/starter-story/content/${facebookId}$`));
  } finally {
    await sql.end();
  }
});

// Opening a row other than the marked Next says what kind of row it was, so
// the next change to Next's order rests on what people actually pick.
test("opening a row that isn't Next records whether it was a sibling, the same platform, or other", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  try {
    const stamp = Date.now();
    const session = await (await page.request.get("/api/auth/session")).json();
    const me = session?.user?.id;
    expect(me).toBeTruthy();
    const create = async (title: string, postType: string) => {
      const res = await page.request.post("/api/production-items", {
        data: {
          title,
          platform: ["linkedin"],
          postType: "linkedin",
          publishedDate: new Date().toISOString().slice(0, 10),
          brand: "starter-story",
          editorUserId: me,
        },
      });
      expect(res.ok(), await res.text()).toBeTruthy();
      const id = (await res.json()).id as string;
      await sql`UPDATE production_items SET status = 'Ready To Publish', post_type = ${postType} WHERE id = ${id}`;
      return id;
    };
    const nextId = await create(`E2E Skip A ${stamp}`, "tiktok");
    await create(`E2E Skip A ${stamp}`, "instagram_post");
    const otherTitle = `E2E Skip B ${stamp}`;
    await create(otherTitle, "tiktok");

    await page.addInitScript((ids) => {
      sessionStorage.setItem("hs:next-rows", JSON.stringify({ ids, at: Date.now() }));
    }, [nextId]);
    const marks: string[] = [];
    page.on("request", (req) => {
      if (req.url().endsWith("/api/usage") && req.method() === "POST") {
        try {
          marks.push(JSON.parse(req.postData() ?? "{}").mark);
        } catch {}
      }
    });

    await page.goto("/starter-story/production");
    const popup = page.getByRole("dialog", { name: "What's new" });
    await popup.getByRole("button", { name: "Got it" }).click({ timeout: 15_000 }).catch(() => {});
    await expect(page.getByTestId("production-next-row")).toHaveCount(1);
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT, fullPage: true });

    // Another post on Next's platform (TikTok), not a sibling.
    await page.getByRole("link", { name: otherTitle }).click();
    await expect(page).toHaveURL(/\/starter-story\/content\//);
    await expect.poll(() => marks).toContain("production:next-row:skipped:same-type");
    expect(marks).not.toContain("production:next-row:open");
  } finally {
    await sql.end();
  }
});
