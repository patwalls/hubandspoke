import { describe, expect, it } from "vitest";
import { extractMentionUserIds } from "@/lib/comments/extract-mentions";
import { buttonHandInMention, isUntouchedPrefill, mentionPrefillHtml, pickHandInMention } from "./hand-in-mention";
import type { Handoff } from "./pick";

const ME = "11111111-1111-1111-1111-111111111111";
const REVIEWER = "22222222-2222-2222-2222-222222222222";
const PRODUCER = "33333333-3333-3333-3333-333333333333";
const span = (id: string, name: string) => `<span data-type="mention" class="mention" data-id="${id}" data-label="${name}">@${name}</span>`;

describe("pickHandInMention", () => {
  it("takes the person from your most recent hand-in note", () => {
    const notes = [
      { body: `<p>${span(PRODUCER, "Pro Ducer")} lmk your thoughts</p>` },
      { body: `<p>${span(REVIEWER, "Re Viewer")} Review &amp; publish.</p>` },
    ];
    expect(pickHandInMention(notes, ME)).toBe(PRODUCER);
  });

  it("skips notes that mention nobody (a bare design link) and yourself", () => {
    const notes = [
      { body: `<p><a href="https://canva.link/x">canva.link/x</a></p>` },
      { body: `<p>${span(ME, "Me")} note to self ${span(REVIEWER, "Re Viewer")}</p>` },
    ];
    expect(pickHandInMention(notes, ME)).toBe(REVIEWER);
  });

  it("offers nothing without a hand-in note that names someone", () => {
    expect(pickHandInMention([], ME)).toBeNull();
    expect(pickHandInMention([{ body: "<p>done</p>" }], ME)).toBeNull();
  });
});

describe("mentionPrefillHtml", () => {
  it("is a real mention the server will notify, followed by a space", () => {
    const html = mentionPrefillHtml({ id: REVIEWER, name: "Re Viewer" });
    expect(extractMentionUserIds(html)).toEqual([REVIEWER]);
    expect(html).toContain(">@Re Viewer</span> </p>");
  });

  it("escapes a name so it can't break the markup", () => {
    const html = mentionPrefillHtml({ id: REVIEWER, name: `A "B" <C>` });
    expect(html).toContain("@A &quot;B&quot; &lt;C&gt;</span>");
    expect(extractMentionUserIds(html)).toEqual([REVIEWER]);
  });
});

describe("isUntouchedPrefill", () => {
  const prefill = mentionPrefillHtml({ id: REVIEWER, name: "Re Viewer" });
  it("matches the editor's echo of the prefill (trailing space dropped or nbsp)", () => {
    expect(isUntouchedPrefill(prefill, prefill)).toBe(true);
    expect(isUntouchedPrefill(prefill.replace(" </p>", "</p>"), prefill)).toBe(true);
    expect(isUntouchedPrefill(prefill.replace(" </p>", "&nbsp;</p>"), prefill)).toBe(true);
  });
  it("is false once something was typed", () => {
    expect(isUntouchedPrefill(prefill.replace(" </p>", " Review &amp; publish.</p>"), prefill)).toBe(false);
  });
});

describe("buttonHandInMention", () => {
  const rita = { id: "u-rita", name: "Rita Reviewer" };
  const sam = { id: "u-sam", name: "Sam Second" };
  const h = (kind: Handoff["kind"]): Handoff => ({ kind, to: "Review", person: rita, others: [sam] });

  it("names the person you sent it to, main choice or one from the menu", () => {
    expect(buttonHandInMention(h("send-to-review"), "u-rita")).toEqual(rita);
    expect(buttonHandInMention(h("send-to-review"), "u-sam")).toEqual(sam);
    expect(buttonHandInMention(h("name-reviewer"), "u-sam")).toEqual(sam);
  });

  it("leaves the box alone when the button hands work back", () => {
    expect(buttonHandInMention(h("approve"), "u-rita")).toBeNull();
    expect(buttonHandInMention(h("assign"), "u-rita")).toBeNull();
    expect(buttonHandInMention(null, "u-rita")).toBeNull();
  });

  it("leaves the box alone for someone not on the button", () => {
    expect(buttonHandInMention(h("send-to-review"), "u-other")).toBeNull();
  });
});
