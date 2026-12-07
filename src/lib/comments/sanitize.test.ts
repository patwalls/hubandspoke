import { describe, it, expect } from "vitest";
import { commentExcerpt, commentText, htmlToPlainText } from "./sanitize";

describe("commentText", () => {
  // The In Production peek showed "Review &amp; publish." — htmlToPlainText
  // keeps text escaped (it feeds HTML emails), and React escapes again.
  it("gives real characters for React to render", () => {
    const body = "<p>Review &amp; publish. 5 &lt; 6 &quot;ok&quot; it&#39;s</p>";
    expect(htmlToPlainText(body)).toContain("Review &amp; publish. 5 &lt; 6");
    expect(commentText(body)).toBe(`Review & publish. 5 < 6 "ok" it's`);
  });
  it("decodes once: a typed '&lt;' stays '&lt;'", () => {
    expect(commentText("<p>&amp;lt;</p>")).toBe("&lt;");
  });
  it("keeps paragraphs as lines", () => {
    expect(commentText("<p>one</p><p>two &amp; three</p>")).toBe("one\ntwo & three");
  });
});

describe("commentExcerpt", () => {
  // Mention emails, the bell and /notifications read "Review &amp; publish"
  // on every hand-in: the stored excerpt was escaped and each sink escaped again.
  it("stores real characters, not entities", () => {
    const body = '<p><span data-type="mention" data-id="u1">@Sam</span> Review &amp; publish. 5 &lt; 6</p>';
    expect(commentExcerpt(body)).toBe("@Sam Review & publish. 5 < 6");
  });
  it("puts the timecode label first and caps at 240", () => {
    expect(commentExcerpt("<p>cut here &amp; there</p>", "at 0:45")).toBe("at 0:45: cut here & there");
    expect(commentExcerpt(`<p>${"a".repeat(300)}</p>`)).toHaveLength(240);
  });
});
