import { describe, it, expect } from "vitest";
import { formatQueueLinks, queueTabForRow, type FormatQueueRow } from "./format-queue";

const NOW = Date.parse("2026-12-09T12:00:00Z");
const recent = "2026-12-01T00:00:00Z";
const old = "2026-09-01T00:00:00Z";

function row(p: Partial<FormatQueueRow>): FormatQueueRow {
  return { sourceType: "repurposed", postType: "x", sourceClipIdeaId: null, agedAt: recent, ...p };
}

// One case per shape the production Idea rows came in (2026-12-09 read).
describe("queueTabForRow", () => {
  it("a clip format's clip idea → its own tab", () => {
    expect(queueTabForRow(row({ postType: "instagram_reel", sourceClipIdeaId: "c1" }), true)).toBe("clip");
  });
  it("a clip format's view-goal row (no clip idea) → Triggered, like the Queue", () => {
    expect(queueTabForRow(row({ postType: "instagram_reel" }), true)).toBe("triggered");
  });
  it("a non-clip derivative's row → Triggered, even with a clip idea linked", () => {
    expect(queueTabForRow(row({ postType: "instagram_post" }), false)).toBe("triggered");
    expect(queueTabForRow(row({ sourceClipIdeaId: "c1" }), false)).toBe("triggered");
    expect(queueTabForRow(row({ postType: null }), false)).toBe("triggered");
  });
  it("a newsletter idea → Newsletters, original or repurposed", () => {
    expect(queueTabForRow(row({ postType: "newsletter" }), false)).toBe("newsletters");
    expect(queueTabForRow(row({ postType: "newsletter", sourceType: "original" }), false)).toBe("newsletters");
  });
  it("rows the Queue never shows → nothing", () => {
    expect(queueTabForRow(row({ postType: "youtube_long" }), false)).toBeNull();
    expect(queueTabForRow(row({ sourceType: "cross_post" }), true)).toBeNull();
    expect(queueTabForRow(row({ sourceType: "repost" }), false)).toBeNull();
    expect(queueTabForRow(row({ sourceType: "original" }), false)).toBeNull();
  });
});

describe("formatQueueLinks", () => {
  it("a clip format links its tab even with nothing waiting", () => {
    expect(formatQueueLinks("starter-story", { name: "X Quotables", isClippableFormat: true }, [], NOW)).toEqual([
      { kind: "clip", label: "Its Queue tab", href: "/starter-story/queue/x-quotables", waiting: 0, older: 0 },
    ]);
  });

  it("counts the Last 30 days view as waiting and the rest as older, per tab", () => {
    const links = formatQueueLinks(
      "starter-story",
      { name: "Repackage Section w/ Hook", isClippableFormat: true },
      [
        row({ sourceClipIdeaId: "a" }),
        row({ sourceClipIdeaId: "b" }),
        row({ sourceClipIdeaId: "c", agedAt: old }),
        row({ agedAt: old }),
      ],
      NOW,
    );
    expect(links).toEqual([
      { kind: "clip", label: "Its Queue tab", href: "/starter-story/queue/repackage-section-w-hook", waiting: 2, older: 1 },
      // Only older rows in Triggered → the link opens the Older view.
      {
        kind: "triggered",
        label: "Triggered",
        href: "/starter-story/queue/triggered?format=Repackage+Section+w%2F+Hook&age=older",
        waiting: 0,
        older: 1,
      },
    ]);
  });

  it("a non-clip format links Triggered filtered to it, only when it has ideas there", () => {
    const fmt = { name: "Framework Carousel", isClippableFormat: false };
    expect(formatQueueLinks("starter-story", fmt, [], NOW)).toEqual([]);
    expect(formatQueueLinks("starter-story", fmt, [row({ postType: "instagram_post" })], NOW)).toEqual([
      { kind: "triggered", label: "Triggered", href: "/starter-story/queue/triggered?format=Framework+Carousel", waiting: 1, older: 0 },
    ]);
  });

  it("a newsletter format links Newsletters filtered to it", () => {
    const links = formatQueueLinks(
      "mfm",
      { name: "Weekly Issue", isClippableFormat: false },
      [row({ postType: "newsletter", sourceType: "original" }), row({ postType: "newsletter" })],
      NOW,
    );
    expect(links).toEqual([
      { kind: "newsletters", label: "Newsletters", href: "/mfm/queue/newsletters?format=Weekly+Issue", waiting: 2, older: 0 },
    ]);
  });

  it("an undated row counts as waiting, like the Queue", () => {
    const [l] = formatQueueLinks("b", { name: "F", isClippableFormat: false }, [row({ agedAt: null })], NOW);
    expect(l.waiting).toBe(1);
  });
});
