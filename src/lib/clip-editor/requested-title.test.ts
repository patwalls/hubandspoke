import { describe, expect, it } from "vitest";
import { createDefaultDoc, createTextLayer, type ClipEditDoc, type TextLayer } from "./doc";
import { applyRequestedTitle, cleanRequestedTitle, titleLayers } from "./requested-title";

const base = () => createDefaultDoc({ startSec: 10, endSec: 40, hook: "The hike that started a fossil business" });
const texts = (d: ClipEditDoc) => d.layers.filter((l): l is TextLayer => l.type === "text");
const hookOf = (d: ClipEditDoc) => texts(d).find((l) => l.role === "hook")!;

/** A generic text layer as the editor adds one. */
function own(doc: ClipEditDoc, text: string, opts: { visible?: boolean; sectionId?: string | null; id?: string } = {}): TextLayer {
  return {
    ...createTextLayer({ text, canvas: doc.canvas }),
    id: opts.id ?? `t-${text.length}-${Math.random().toString(36).slice(2, 6)}`,
    visible: opts.visible ?? true,
    sectionId: opts.sectionId ?? null,
  };
}

/** The shape on the science-of-scaling reels (prod, 2026-12): hook hidden,
 *  the look's "Your title 50 Char" slot hidden, the editor's title visible
 *  on the body scene. */
function retitled(title: string, extra: (d: ClipEditDoc) => TextLayer[] = () => []): ClipEditDoc {
  const d = base();
  const layers = d.layers.map((l) => (l.type === "text" && l.role === "hook" ? { ...l, visible: false } : l));
  const doc = { ...d, layers };
  return { ...doc, layers: [...layers, own(doc, "Your title 50 Char", { visible: false }), own(doc, title, { sectionId: "body" }), ...extra(doc)] };
}

describe("cleanRequestedTitle", () => {
  it("takes the title as written, quotes and extra spaces off", () => {
    expect(cleanRequestedTitle('  "Your AI Sales Skill Writes Bad Emails.  Here\'s the fix" ')).toBe("Your AI Sales Skill Writes Bad Emails. Here's the fix");
    expect(cleanRequestedTitle("“How to Acquire Your First Customer”")).toBe("How to Acquire Your First Customer");
  });

  it("keeps quotes that are part of the title", () => {
    expect(cleanRequestedTitle('The "Prospecting" side of Dinosaur Digging')).toBe('The "Prospecting" side of Dinosaur Digging');
    expect(cleanRequestedTitle('"Radical transparency" or "You can waste time"')).toBe('"Radical transparency" or "You can waste time"');
  });

  it("refuses nothing, non-strings and paragraphs", () => {
    expect(cleanRequestedTitle("  ")).toBeNull();
    expect(cleanRequestedTitle(null)).toBeNull();
    expect(cleanRequestedTitle("x".repeat(121))).toBeNull();
  });
});

describe("applyRequestedTitle (titles-learn M2)", () => {
  it("visible hook = the title: its words change, its look stays", () => {
    const d = base();
    const out = applyRequestedTitle(d, "This $500 Hike Started a Fossil Business.")!;
    expect(hookOf(out).text).toBe("This $500 Hike Started a Fossil Business.");
    expect(hookOf(out).style.fontId).toBe(hookOf(d).style.fontId);
    expect(hookOf(out).yPct).toBe(hookOf(d).yPct);
    expect(out.layers.length).toBe(d.layers.length);
  });

  it("hook hidden: the editor's visible title changes; hidden layers are left alone", () => {
    const d = retitled("Ask the AI why to fix it");
    const out = applyRequestedTitle(d, "Your AI Sales Skill Writes Bad Emails. Here's the fix")!;
    const shown = texts(out).filter((l) => l.visible);
    expect(shown.map((l) => l.text)).toEqual(["Your AI Sales Skill Writes Bad Emails. Here's the fix"]);
    expect(hookOf(out).text).toBe("The hike that started a fossil business");
    expect(texts(out).find((l) => l.text === "Your title 50 Char")?.visible).toBe(false);
  });

  it("the same title on two scenes changes on both", () => {
    const d = retitled("The Business of $4M T-Rex Bones, explained", (doc) => [
      own(doc, "The Business of $4M T-Rex Bones, explained", { sectionId: "sec-544876" }),
    ]);
    const out = applyRequestedTitle(d, "SOLD: $40 Million Dinosaur")!;
    expect(texts(out).filter((l) => l.visible).map((l) => l.text)).toEqual(["SOLD: $40 Million Dinosaur", "SOLD: $40 Million Dinosaur"]);
  });

  it("a longer title shrinks to fit its box; a short one never grows", () => {
    // A big title card, like the reels' look (the default hook is small).
    const b = base();
    const d = { ...b, layers: b.layers.map((l) => (l.type === "text" && l.role === "hook" ? { ...l, style: { ...l.style, sizePct: 9 } } : l)) };
    const long = applyRequestedTitle(d, "The Business of Four Million Dollar T-Rex Bones Explained By The Man Who Digs Them Up Every Summer")!;
    expect(hookOf(long).style.sizePct).toBeLessThan(hookOf(d).style.sizePct);
    const short = applyRequestedTitle(d, "SOLD")!;
    expect(hookOf(short).style.sizePct).toBe(hookOf(d).style.sizePct);
  });

  it("two different texts on screen (a title and a CTA) can't be told apart → null", () => {
    const d = retitled("Here are the 3 Most Common Sales Objections", (doc) => [own(doc, "Follow for part 2")]);
    expect(titleLayers(d)).toBeNull();
    expect(applyRequestedTitle(d, "Beat Every Sales Objection")).toBeNull();
  });

  it("nothing on screen → no title to change", () => {
    const d = base();
    const bare = { ...d, layers: d.layers.map((l) => (l.type === "text" ? { ...l, visible: false } : l)) };
    expect(applyRequestedTitle(bare, "Anything")).toBeNull();
  });
});
