import { test, expect } from "@playwright/test";
import { renderCommentEmail } from "../../src/lib/email-templates/comment-email";

// mentions-land M3: a mention that answers your own earlier comment quotes it
// first. No inbox in e2e, so render the email HTML the worker sends and look.
test("mention email quotes the comment it answers", async ({ page }) => {
  const { html } = renderCommentEmail({
    kind: "mention",
    name: "Sam",
    itemTitle: "How I grew a newsletter to 40k — short clip",
    commentAuthor: "Alex",
    commentBody: "@Sam trimmed the first 3 seconds & swapped the hook — Review & publish",
    itemUrl: "http://localhost:3000/starter-story/content/abc#comment-def",
    repliedTo: "Can we cut the slow intro? The hook lands at 0:04.",
  });
  await page.setViewportSize({ width: 640, height: 560 });
  await page.setContent(
    `<body style="font-family:-apple-system,Segoe UI,sans-serif;font-size:14px;max-width:560px;margin:24px">${html}</body>`,
  );
  const text = await page.locator("body").innerText();
  expect(text.indexOf("You wrote:")).toBeGreaterThan(-1);
  expect(text.indexOf("The hook lands at 0:04.")).toBeLessThan(text.indexOf("Alex replied:"));
  await expect(page.getByText("Review & publish")).toBeVisible();
  if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT, fullPage: true });
});
