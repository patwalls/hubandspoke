import { describe, expect, it } from "vitest";
import { renderCommentEmail, REPLIED_TO_MAX } from "./comment-email";

const base = {
  kind: "mention" as const,
  name: "Sam",
  itemTitle: "Q&A clip",
  commentAuthor: "Alex",
  commentBody: "@Sam fixed it <3",
  itemUrl: "https://example.test/starter-story/content/1#comment-2",
};

describe("renderCommentEmail", () => {
  it("a plain mention has no reply context", () => {
    const e = renderCommentEmail(base);
    expect(e.subject).toBe('Alex mentioned you on "Q&A clip"');
    expect(e.text).not.toContain("You wrote:");
    expect(e.html).not.toContain("You wrote:");
    expect(e.html).toContain("@Sam fixed it &lt;3");
    expect(e.html).toContain("Q&amp;A clip");
  });

  it("a reply quotes the recipient's words first, then the reply", () => {
    const e = renderCommentEmail({ ...base, repliedTo: "Can you trim\nthe intro?" });
    const t = e.text;
    expect(t.indexOf("You wrote:")).toBeGreaterThan(-1);
    expect(t).toContain("> Can you trim\n> the intro?");
    expect(t.indexOf("> the intro?")).toBeLessThan(t.indexOf("Alex replied:"));
    expect(t.indexOf("Alex replied:")).toBeLessThan(t.indexOf("@Sam fixed it"));
    expect(e.html).toContain("Can you trim<br />the intro?");
    expect(e.html.indexOf("You wrote:")).toBeLessThan(e.html.indexOf("@Sam fixed it"));
  });

  it("escapes and clips the quoted comment; blank context is dropped", () => {
    const long = "<b>" + "x".repeat(REPLIED_TO_MAX + 50);
    const e = renderCommentEmail({ ...base, repliedTo: long });
    expect(e.html).toContain("&lt;b&gt;");
    expect(e.html).not.toContain("<b>x");
    expect(e.text).toContain("…");
    expect(renderCommentEmail({ ...base, repliedTo: "   " }).text).not.toContain("You wrote:");
  });

  it("the comment verb and subject", () => {
    const e = renderCommentEmail({ ...base, kind: "comment", repliedTo: "ok?" });
    expect(e.subject).toBe('Alex commented on "Q&A clip"');
    expect(e.text).toContain("Alex replied:");
  });
});
