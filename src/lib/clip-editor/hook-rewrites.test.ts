import { describe, expect, it } from "vitest";
import { applyLook, createDefaultDoc, createTextElement, createTextLayer, lookFromDoc, type ClipEditDoc, type TextLayer } from "./doc";
import { cleanOnScreenTitle, collectHookRewrites, hookKey, hookRewrite, hookRewritesBlock, isRetitle, onScreenTitleBlock, shippedHookLine, startInTitleSlot, startingHookText, startsWithTitle, summarizeHookRewrites } from "./hook-rewrites";

const AI = "Instead of building, he spent 60 to 70 percent of his week on the sales floor watching his team";
const clip = (hook = AI): ClipEditDoc => structuredClone(createDefaultDoc({ startSec: 0, endSec: 30, hook }));
const hookOf = (d: ClipEditDoc) => d.layers.find((l): l is TextLayer => l.type === "text" && l.role === "hook")!;
const withOwnText = (d: ClipEditDoc, text: string, yPct?: number) => {
  const l = createTextLayer({ text, canvas: d.canvas });
  if (yPct != null) l.yPct = yPct;
  d.layers.push(l);
  return d;
};

describe("hookRewrite (what the editor shipped instead of the AI hook)", () => {
  it("an untouched clip, or one where the editor only tidied emoji, spaces and punctuation, is not a rewrite", () => {
    expect(hookRewrite(AI, clip())).toBeNull();
    const tidied = clip("Bro built an app that won't let you fake your workouts...🤯");
    hookOf(tidied).text = "Bro built an app that won't let you fake your workouts ";
    expect(hookRewrite("Bro built an app that won't let you fake your workouts...🤯", tidied)).toBeNull();
  });

  it("a hook cut down in place is a rewrite", () => {
    const d = clip("Four AI models, one ad, one clear winner. Here's which one gets the tiny label text right.");
    hookOf(d).text = "Four AI models, one ad, one clear winner.";
    expect(hookRewrite("Four AI models, one ad, one clear winner. Here's which one gets the tiny label text right.", d)).toEqual({
      ai: "Four AI models, one ad, one clear winner. Here's which one gets the tiny label text right.",
      shipped: "Four AI models, one ad, one clear winner.",
    });
  });

  it("hook hidden + own text: the editor's lines are what shipped, top to bottom, each once", () => {
    const d = clip();
    hookOf(d).visible = false;
    withOwnText(d, "comment 'atlas' for the list", 80);
    withOwnText(d, "We started cold calling ourselves.", 10);
    withOwnText(d, "We started cold calling ourselves.", 12); // a duplicate box
    expect(shippedHookLine(d)).toBe("We started cold calling ourselves. / comment 'atlas' for the list");
    expect(hookRewrite(AI, d)?.shipped).toBe("We started cold calling ourselves. / comment 'atlas' for the list");
  });

  it("hook hidden with no words on screen teaches nothing; no AI hook teaches nothing", () => {
    const d = clip();
    hookOf(d).visible = false;
    expect(hookRewrite(AI, d)).toBeNull();
    const e = withOwnText(clip(), "Some line");
    expect(hookRewrite(null, e)).toBeNull();
  });
});

describe("collectHookRewrites + hookRewritesBlock", () => {
  it("keeps one pair per shipped line, newest first, capped", () => {
    const rows = ["Line one", "line one!", "Line two", "Line three"].map((t) => {
      const d = clip();
      hookOf(d).text = t;
      return { aiHook: AI, doc: d };
    });
    expect(collectHookRewrites(rows, 2).map((p) => p.shipped)).toEqual(["Line one", "Line two"]);
  });

  it("no pairs → no block; pairs → both sides quoted", () => {
    expect(hookRewritesBlock([])).toBeNull();
    const b = hookRewritesBlock([{ ai: AI, shipped: "We started cold calling ourselves." }])!;
    expect(b).toContain(`AI wrote: "${AI}"`);
    expect(b).toContain('Editor shipped: "We started cold calling ourselves."');
  });

  it("hookKey folds case, emoji and punctuation only", () => {
    expect(hookKey("Bro's app…🤯 ")).toBe(hookKey("bro s app"));
    expect(hookKey("Line one")).not.toBe(hookKey("Line two"));
  });
});

describe("summarizeHookRewrites (the format page's line, hooks-learn M2)", () => {
  const shipped = (t: string) => {
    const d = clip();
    hookOf(d).text = t;
    return { aiHook: AI, doc: d };
  };
  const hidden = () => {
    const d = clip();
    hookOf(d).visible = false;
    return { aiHook: AI, doc: d };
  };

  it("counts only clips that started from an AI hook and show words; pairs are the writer's pairs", () => {
    const rows = [shipped("Line one"), shipped("Line one"), { aiHook: AI, doc: clip() }, hidden(), { aiHook: null, doc: clip() }];
    expect(summarizeHookRewrites(rows)).toEqual({ clips: 3, rewritten: 2, pairs: [{ ai: AI, shipped: "Line one" }], retitled: 0, startsWithTitle: false, titled: 0 });
  });

  it("too few clips, or editors kept every AI hook → nothing to say", () => {
    expect(summarizeHookRewrites([shipped("Line one"), shipped("Line two")])).toBeNull();
    expect(summarizeHookRewrites([0, 1, 2].map(() => ({ aiHook: AI, doc: clip() })))).toBeNull();
  });
});

describe("retitling formats (hooks-learn M3)", () => {
  const kept = () => ({ aiHook: AI, doc: clip() });
  const cutInPlace = () => {
    const d = clip();
    hookOf(d).text = "70% on the sales floor";
    return { aiHook: AI, doc: d };
  };
  const retitled = (t = "From objection to booked meeting") => {
    const d = withOwnText(clip(), t);
    hookOf(d).visible = false;
    return { aiHook: AI, doc: d };
  };

  it("a retitle is hook hidden + the editor's own words; a cut in place or a bare hide is not", () => {
    expect(isRetitle(retitled().doc)).toBe(true);
    expect(isRetitle(cutInPlace().doc)).toBe(false);
    const bare = clip();
    hookOf(bare).visible = false;
    expect(isRetitle(bare)).toBe(false);
    // Own text next to a VISIBLE hook is a sticker, not a title.
    expect(isRetitle(withOwnText(clip(), "extra"))).toBe(false);
  });

  it("most clips retitled → new ideas start with a title; a brand that keeps the AI hook does not", () => {
    // One brand: 4 of 4 retitled.
    expect(startsWithTitle([retitled(), retitled(), retitled(), retitled()])).toBe(true);
    // Another brand: 1 cut in place, 4 kept (0 of 5 retitled).
    expect(startsWithTitle([cutInPlace(), kept(), kept(), kept(), kept()])).toBe(false);
    // Half is enough; under half is not; too few clips says nothing.
    expect(startsWithTitle([retitled(), retitled(), kept(), cutInPlace()])).toBe(true);
    expect(startsWithTitle([retitled(), kept(), kept()])).toBe(false);
    expect(startsWithTitle([retitled(), retitled()])).toBe(false);
    const s = summarizeHookRewrites([retitled("A"), retitled("B"), kept()]);
    expect(s).toMatchObject({ clips: 3, rewritten: 2, retitled: 2, startsWithTitle: true });
  });

  it("a new edit starts with the idea's title when it has one, else the hook", () => {
    expect(startingHookText({ hook: AI, onScreenTitle: "  Why  cold email works " })).toBe("Why cold email works");
    expect(startingHookText({ hook: AI, onScreenTitle: null })).toBe(AI);
    expect(startingHookText({ hook: AI, onScreenTitle: "   " })).toBe(AI);
    expect(startingHookText({ hook: AI })).toBe(AI);
  });

  it("the writer's title is cleaned; quotes stripped; missing or overlong → null", () => {
    expect(cleanOnScreenTitle(' "How to book the meeting" ')).toBe("How to book the meeting");
    expect(cleanOnScreenTitle(undefined)).toBeNull();
    expect(cleanOnScreenTitle("")).toBeNull();
    expect(cleanOnScreenTitle(AI)).toBeNull();
  });
});

describe("titles-learn M1: the writer learns from its OWN titles, not the long hook", () => {
  const AI_TITLE = "The hike that started a fossil business";
  // A title-slot clip as it opens since hooks-learn M4: hook hidden, the AI
  // title in the editor's own (generic) layer.
  const titled = (shipped: string) => {
    const d = withOwnText(clip(), shipped);
    hookOf(d).visible = false;
    return { aiHook: AI, aiTitle: AI_TITLE, doc: d };
  };

  it("a kept AI title is NOT a rewrite (it used to count against the long hook)", () => {
    const row = titled("The hike that started a fossil business.");
    expect(hookRewrite(row.aiHook, row.doc)).not.toBeNull(); // the old comparison
    expect(hookRewrite(row.aiHook, row.doc, row.aiTitle)).toBeNull();
  });

  it("a changed title pairs the AI's title with the shipped one, marked as a title", () => {
    const row = titled("This $500 Hike Started a Fossil Business.");
    expect(hookRewrite(row.aiHook, row.doc, row.aiTitle)).toEqual({
      ai: AI_TITLE,
      shipped: "This $500 Hike Started a Fossil Business.",
      kind: "title",
    });
  });

  it("clips without an AI title keep the hook comparison", () => {
    const d = clip();
    hookOf(d).text = "70% on the sales floor";
    expect(hookRewrite(AI, d, null)).toEqual({ ai: AI, shipped: "70% on the sales floor" });
    expect(hookRewrite(AI, d, "  ")).toEqual({ ai: AI, shipped: "70% on the sales floor" });
  });

  it("the format page counts changed titles and knows the clips started with titles", () => {
    const s = summarizeHookRewrites([
      titled("This $500 Hike Started a Fossil Business."),
      titled("The hike that started a fossil business"),
      titled("SOLD: $40 Million Dinosaur"),
    ]);
    expect(s).toMatchObject({ clips: 3, rewritten: 2, titled: 3, startsWithTitle: true });
    expect(s?.pairs.every((p) => p.kind === "title")).toBe(true);
  });

  it("the prompt labels title pairs as titles, and the title ask says to write like the shipped ones only when there are some", () => {
    const pairs = collectHookRewrites([titled("SOLD: $40 Million Dinosaur")]);
    expect(hookRewritesBlock(pairs)).toContain(`- AI title: "${AI_TITLE}"\n  Shipped title: "SOLD: $40 Million Dinosaur"`);
    expect(onScreenTitleBlock(pairs)).toContain("the way the shipped ones read");
    expect(onScreenTitleBlock(pairs)).toContain("Never invent a number");
    expect(onScreenTitleBlock([{ ai: AI, shipped: "x" }])).not.toContain("the way the shipped ones read");
    expect(onScreenTitleBlock()).not.toContain("the way the shipped ones read");
  });
});

describe("startInTitleSlot (hooks-learn M4: the title where the editors put it)", () => {
  const TITLE = "What it costs to sell a dinosaur";
  // A format look like one brand's: the hook visible AND its own title slot
  // (a whole-clip "Title" element still saying its placeholder).
  const lookWithSlot = () => {
    const d = createDefaultDoc({ startSec: 0, endSec: 30, hook: "Your hook goes here" });
    const slot = createTextElement({ kind: "title", canvas: d.canvas, sectionId: null });
    return lookFromDoc({ ...d, layers: [...d.layers, { ...slot, text: "Your title 50 Char" }] });
  };
  const fresh = (introRanges: { startSec: number; endSec: number }[] = []) =>
    applyLook(createDefaultDoc({ startSec: 100, endSec: 130, hook: TITLE, introRanges }), lookWithSlot());
  const texts = (d: ClipEditDoc) => d.layers.filter((l): l is TextLayer => l.type === "text");

  it("fills the look's title slot and starts the hook hidden (was: hook over a placeholder)", () => {
    const before = fresh();
    // Without M4 a new clip shows the hook AND "Your title 50 Char".
    expect(texts(before).filter((l) => l.visible).map((l) => l.text)).toEqual([TITLE, "Your title 50 Char"]);
    const d = startInTitleSlot(before, `  ${TITLE} `);
    const slot = texts(d).find((l) => l.role === "generic")!;
    expect(slot).toMatchObject({ text: TITLE, visible: true, sectionId: null, yPct: 62 });
    expect(texts(d).find((l) => l.role === "hook")!.visible).toBe(false);
    // What it ships with, untouched, is the title — not a rewrite to learn from.
    expect(shippedHookLine(d)).toBe(TITLE);
  });

  it("a clip that opens with an intro shows the title on its main section only", () => {
    const d = startInTitleSlot(fresh([{ startSec: 10, endSec: 14 }]), TITLE);
    expect(texts(d).find((l) => l.role === "generic")!.sectionId).toBe("body");
  });

  it("no title, no slot, or two candidates → the doc is left alone", () => {
    const d = fresh();
    expect(startInTitleSlot(d, null)).toBe(d);
    expect(startInTitleSlot(d, "  ")).toBe(d);
    const plain = createDefaultDoc({ startSec: 0, endSec: 30, hook: TITLE });
    expect(startInTitleSlot(plain, TITLE)).toBe(plain);
    // A fixed CTA beside the slot: can't tell which is the title.
    const two = withOwnText(fresh(), "Follow for more");
    expect(startInTitleSlot(two, TITLE)).toBe(two);
  });
});
