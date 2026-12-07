/**
 * The comment and @-mention emails (one template, two verbs).
 *
 * `repliedTo` (mentions-land M3): when the comment answers something the
 * recipient wrote earlier on the same post, the email quotes their words
 * first ("You wrote: …"), then the reply — so the email reads as the two
 * lines of a conversation and can be answered without opening the post to
 * find out what is being answered. In 30 days to 2026-12-07, 51 of 97
 * emailed mentions answered the recipient's own earlier comment.
 */

export type CommentEmailInput = {
  kind: "comment" | "mention";
  name?: string | null;
  itemTitle: string | null;
  commentAuthor: string | null;
  commentBody: string;
  itemUrl: string;
  /** Plain text of the recipient's own earlier comment this one answers. */
  repliedTo?: string | null;
};

export const COMMENT_EMAIL_MAX = 400;
export const REPLIED_TO_MAX = 280;

function clip(s: string, max: number): string {
  const t = s.trim();
  return t.length > max ? t.slice(0, max) + "…" : t;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Gmail strips `white-space:pre-wrap` on many elements, so line breaks the
// author typed become <br /> tags.
function escapeHtmlWithBreaks(s: string): string {
  return escapeHtml(s).replace(/\r\n|\r|\n/g, "<br />");
}

export function renderCommentEmail(input: CommentEmailInput): {
  subject: string;
  text: string;
  html: string;
} {
  const greeting = input.name ? `Hi ${input.name},` : "Hi,";
  const title = input.itemTitle || "(Untitled)";
  const author = input.commentAuthor || "A teammate";
  const verb = input.kind === "mention" ? "mentioned you on" : "commented on";
  const excerpt = clip(input.commentBody, COMMENT_EMAIL_MAX);
  const repliedTo = input.repliedTo?.trim()
    ? clip(input.repliedTo, REPLIED_TO_MAX)
    : null;
  const accent = input.kind === "mention" ? "#16a34a" : "#d4d4d4";
  const tint = input.kind === "mention" ? "#f6fbf7" : "#fafafa";

  const subject = `${author} ${verb} "${title}"`;

  const text = [
    greeting,
    "",
    `${author} ${verb} "${title}":`,
    "",
    ...(repliedTo
      ? [
          "You wrote:",
          ...repliedTo.split(/\r\n|\r|\n/).map((l) => `> ${l}`),
          "",
          `${author} replied:`,
        ]
      : []),
    excerpt,
    "",
    input.itemUrl,
    "",
    "— Hub & Spoke",
  ].join("\n");

  const repliedToHtml = repliedTo
    ? `
      <p style="margin:16px 0 4px;color:#666;font-size:12px;">You wrote:</p>
      <blockquote style="margin:0 0 12px;padding:8px 12px;border-left:3px solid #e5e5e5;color:#666;font-size:13px;">${escapeHtmlWithBreaks(repliedTo)}</blockquote>
      <p style="margin:12px 0 4px;color:#666;font-size:12px;">${escapeHtml(author)} replied:</p>`
    : "";

  const html = `
      <p>${escapeHtml(greeting)}</p>
      <p><strong>${escapeHtml(author)}</strong> ${verb} <strong>${escapeHtml(title)}</strong>:</p>${repliedToHtml}
      <blockquote style="margin:${repliedTo ? "0 0 16px" : "16px 0"};padding:10px 14px;border-left:3px solid ${accent};background:${tint};color:#333;white-space:pre-wrap;">${escapeHtmlWithBreaks(excerpt)}</blockquote>
      <p><a href="${input.itemUrl}" style="background:#16a34a;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none;display:inline-block;">Reply in Hub &amp; Spoke</a></p>
      <p style="color:#666;font-size:12px;">Or paste this link into your browser: <br/><a href="${input.itemUrl}">${input.itemUrl}</a></p>
      <p style="color:#999;font-size:12px;">— Hub &amp; Spoke</p>
    `;

  return { subject, text, html };
}
