import { describe, it, expect } from "vitest";
import { replyDraft, replyLabel, replyTarget } from "./reply-prefill";
import { extractMentionUserIds } from "./extract-mentions";

const RITA = "3f2b9c1e-8a4d-4c2e-9b7a-1d2e3f4a5b6c";
const OTHER = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const rita = { id: RITA, name: "Rita Reviewer" };

describe("replyTarget", () => {
  const base = { id: "c1", isMine: false, user: { id: RITA, name: "Rita Reviewer", email: "r@x.test" } };
  it("answers the comment's author", () => {
    expect(replyTarget(base)).toEqual(rita);
  });
  it("offers nothing on your own comment, an account-less import, or an unsaved comment", () => {
    expect(replyTarget({ ...base, isMine: true })).toBeNull();
    expect(replyTarget({ ...base, user: null })).toBeNull();
    expect(replyTarget({ ...base, id: "temp-3" })).toBeNull();
  });
  it("falls back to the email's name when the account has none", () => {
    expect(replyTarget({ ...base, user: { id: RITA, name: null, email: "rita@x.test" } })?.name).toBe("rita");
  });
});

describe("replyLabel", () => {
  it("uses the first name", () => {
    expect(replyLabel(rita)).toBe("Reply to Rita");
  });
});

describe("replyDraft", () => {
  it("starts an empty box with the mention", () => {
    for (const empty of ["", "<p></p>"]) {
      const out = replyDraft(empty, rita);
      expect(extractMentionUserIds(out)).toEqual([RITA]);
      expect(out).toContain("@Rita Reviewer");
    }
  });
  it("keeps what you already typed, mention in front", () => {
    const out = replyDraft("<p>looks good</p>", rita);
    expect(out.startsWith('<p><span class="mention"')).toBe(true);
    expect(out).toContain("looks good</p>");
    expect(out.match(/<p>/g)).toHaveLength(1);
  });
  it("doesn't stack a second mention of the same person", () => {
    const once = replyDraft("", rita);
    expect(replyDraft(once, rita)).toBe(once);
  });
  it("adds them next to someone else already mentioned", () => {
    const other = replyDraft("", { id: OTHER, name: "Oscar" });
    expect(extractMentionUserIds(replyDraft(other, rita)).sort()).toEqual([RITA, OTHER].sort());
  });
});
