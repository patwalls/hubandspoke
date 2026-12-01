import { HINT_CARDS } from "./hint-ids";
import { describe, it, expect } from "vitest";
import { unseenFor, popupFor, pillGreets, visibleTo, hrefFor, usesAnyScreen, needsOpenedScreens, MAX_POPUP, POPUP_COOLDOWN_HOURS } from "./index";
import { WHATS_NEW, type WhatsNewEntry } from "./entries";

const card = (id: string, shippedAt: string, extra: Partial<WhatsNewEntry> = {}): WhatsNewEntry => ({
  id,
  shippedAt,
  kind: "feature",
  title: id,
  body: id,
  ...extra,
});

const editor = { email: "editor@example.com", role: "creator" };
const admin = { email: "boss@example.com", role: "admin" };

describe("unseenFor", () => {
  const entries = [card("new", "2026-10-20T00:00:00Z"), card("old", "2026-10-01T00:00:00Z")];

  it("shows only cards shipped after the last dismissal", () => {
    const seen = new Date("2026-10-10T00:00:00Z");
    expect(unseenFor(editor, seen, new Date("2026-01-01"), entries).map((e) => e.id)).toEqual(["new"]);
  });

  it("falls back to account creation, so new teammates don't get the backlog", () => {
    const created = new Date("2026-10-15T00:00:00Z");
    expect(unseenFor(editor, null, created, entries).map((e) => e.id)).toEqual(["new"]);
  });

  it(`caps the pop-up at ${MAX_POPUP} cards`, () => {
    const many = Array.from({ length: 9 }, (_, i) => card(`c${i}`, `2026-10-${10 + i}T00:00:00Z`));
    expect(unseenFor(editor, null, new Date("2026-01-01"), many)).toHaveLength(MAX_POPUP);
  });
});

describe("popupFor", () => {
  // Six cards shipped on one day popped up ~4 times per person: every card
  // reopened the dialog on the next page load. At most one pop-up a day now.
  const created = new Date("2026-01-01T00:00:00Z");
  const entries = [
    card("evening", "2026-10-31T18:30:00Z"),
    card("noon", "2026-10-31T12:00:00Z"),
    card("old", "2026-10-01T00:00:00Z"),
  ];
  const hoursAfter = (iso: string, h: number) => new Date(new Date(iso).getTime() + h * 3_600_000);

  it("holds new cards while the last pop-up was dismissed less than a day ago", () => {
    const seen = new Date("2026-10-31T13:00:00Z"); // dismissed the noon card
    expect(popupFor(editor, seen, created, hoursAfter("2026-10-31T13:00:00Z", 6), entries)).toEqual([]);
  });

  it(`pops the held cards together once ${POPUP_COOLDOWN_HOURS} hours have passed`, () => {
    const seen = new Date("2026-10-31T13:00:00Z");
    const ids = popupFor(editor, seen, created, hoursAfter("2026-10-31T13:00:00Z", POPUP_COOLDOWN_HOURS), entries).map((e) => e.id);
    expect(ids).toEqual(["evening"]);
  });

  it("pops right away for someone who has never dismissed it", () => {
    const ids = popupFor(editor, null, new Date("2026-10-30T00:00:00Z"), new Date("2026-10-31T19:00:00Z"), entries).map((e) => e.id);
    expect(ids).toEqual(["evening", "noon"]);
  });

  it("measures the wait from when it was dismissed, not from a card stamped ahead of the clock", () => {
    // /api/whats-new/seen stamps the newest card's shippedAt when it is ahead of now.
    const seen = new Date("2026-10-31T20:00:00Z");
    expect(popupFor(editor, seen, created, new Date("2026-10-31T19:00:00Z"), entries)).toEqual([]);
  });
});

describe("cards whose control wears a New pill", () => {
  // The pop-up's "Try it" got no click after 10-31; the pill is what greets
  // people where they work, so the pop-up stops interrupting for those cards.
  const created = new Date("2026-01-01T00:00:00Z");
  const pills = new Set(["pill"]);
  const entries = [card("pill", "2026-11-21T00:00:00Z"), card("plain", "2026-11-20T00:00:00Z")];
  const days = (n: number) => new Date(new Date("2026-11-21T00:00:00Z").getTime() + n * 86_400_000);

  it("leaves the card out of the pop-up while its pill can still show", () => {
    expect(popupFor(editor, null, created, days(1), entries, pills).map((e) => e.id)).toEqual(["plain"]);
    expect(popupFor(editor, null, created, days(14), entries, pills).map((e) => e.id)).toEqual(["plain"]);
  });

  it("pops it up again once the pill has aged out, for someone who hasn't been back", () => {
    expect(popupFor(editor, null, created, days(15), entries, pills).map((e) => e.id)).toEqual(["pill", "plain"]);
  });

  it("keeps it in the full list", () => {
    expect(visibleTo(editor, entries).map((e) => e.id)).toContain("pill");
  });

  it("no pop-up at all when the only new card wears a pill", () => {
    expect(popupFor(editor, null, created, days(1), [entries[0]], pills)).toEqual([]);
  });

  it("frees the pop-up slot for another card instead of counting the pill card toward the cap", () => {
    const many = [card("pill", "2026-11-21T00:00:00Z"), ...Array.from({ length: MAX_POPUP }, (_, i) => card(`c${i}`, `2026-11-1${i}T00:00:00Z`))];
    const shown = popupFor(editor, null, created, days(1), many, pills);
    expect(shown).toHaveLength(MAX_POPUP);
    expect(shown.map((e) => e.id)).not.toContain("pill");
  });

  it("knows the real pill cards", () => {
    // Read the live HINT_CARDS (not a hard-coded id): a pill retired later
    // (e.g. Quick review, folded 12-01 in #292) must not break this test.
    for (const id of Object.values(HINT_CARDS)) {
      const entry = WHATS_NEW.find((e) => e.id === id)!;
      expect(entry, id).toBeDefined();
      const shipped = Date.parse(entry.shippedAt);
      expect(pillGreets(entry, new Date(shipped + 86_400_000))).toBe(true);
      expect(pillGreets(entry, new Date(shipped + 15 * 86_400_000))).toBe(false);
    }
    // A card whose pill was retired goes back to the pop-up.
    const quickReview = WHATS_NEW.find((e) => e.id === "2026-11-21-peek-approve")!;
    expect(pillGreets(quickReview, new Date("2026-11-22T00:00:00Z"))).toBe(false);
  });
});

describe("visibleTo", () => {
  it("hides admin-only cards from non-admins", () => {
    const entries = [card("a", "2026-10-20T00:00:00Z", { audience: { adminOnly: true } })];
    expect(visibleTo(editor, entries)).toHaveLength(0);
    expect(visibleTo(admin, entries)).toHaveLength(1);
  });

  it("hides a flagged card from people without the flag", () => {
    const entries = [card("f", "2026-10-20T00:00:00Z", { audience: { flag: "newsletterTemplateAdmin" } })];
    expect(visibleTo(editor, entries)).toHaveLength(0);
    expect(visibleTo({ email: "sam@starterstory.com", role: "admin" }, entries)).toHaveLength(1);
  });
});

describe("hrefFor", () => {
  it("fills the brand placeholder", () => {
    expect(hrefFor(card("x", "2026-10-20T00:00:00Z", { href: "/[brand]/queue" }), "matg")).toBe("/matg/queue");
  });
});

describe("WHATS_NEW", () => {
  it("is newest first with unique ids", () => {
    const ids = WHATS_NEW.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    const times = WHATS_NEW.map((e) => new Date(e.shippedAt).getTime());
    expect(times.every((t) => !Number.isNaN(t))).toBe(true);
    expect([...times].sort((a, b) => b - a)).toEqual(times);
  });

  it("has no card stamped ahead of the clock", () => {
    // A card stamped hours ahead (12:00 written at 03:15) silences every card
    // shipped before that time for anyone who dismisses it: /api/whats-new/seen
    // stores the newest card's stamp as "seen up to", and newest-first order
    // forces the next card to be stamped ahead too. Stamp the real ship time.
    const slackMs = 15 * 60_000;
    const ahead = WHATS_NEW.filter((e) => new Date(e.shippedAt).getTime() > Date.now() + slackMs).map((e) => e.id);
    expect(ahead).toEqual([]);
  });
});

describe("cards about one screen (audience.usersOf)", () => {
  // 206 pop-ups in two weeks got 6 clicks: a reviewer who only ever opens the
  // posts they're sent saw a pop-up on 8 of 10 page loads, about In
  // Production shortcuts and the Content list — screens they never open.
  const created = new Date("2026-01-01T00:00:00Z");
  const now = new Date("2026-11-03T12:00:00Z");
  const entries = [
    card("production-keys", "2026-11-02T00:00:00Z", { audience: { usersOf: ["/[brand]/production"] } }),
    card("for-everyone", "2026-11-01T00:00:00Z"),
    card("queue-tabs", "2026-10-31T00:00:00Z", { audience: { usersOf: ["/[brand]/queue/*"] } }),
  ];
  const reviewer = { ...editor, openedScreens: ["/[brand]/content/[id]", "whats-new:popup"] };

  it("holds a card back from someone who never opens its screen", () => {
    expect(popupFor(reviewer, null, created, now, entries).map((e) => e.id)).toEqual(["for-everyone"]);
  });

  it("shows it to people who do", () => {
    const producer = { ...editor, openedScreens: ["/[brand]/production", "/[brand]/queue/x-quotables"] };
    expect(popupFor(producer, null, created, now, entries).map((e) => e.id)).toEqual([
      "production-keys",
      "for-everyone",
      "queue-tabs",
    ]);
  });

  it("shows every card when what they opened is unknown (lookup skipped or failed)", () => {
    expect(popupFor(editor, null, created, now, entries)).toHaveLength(3);
  });

  it("keeps every card in the full list", () => {
    expect(visibleTo(reviewer, entries)).toHaveLength(3);
  });

  it("only looks up usage when a card that could pop up names screens", () => {
    expect(needsOpenedScreens(editor, null, created, now, entries)).toBe(true);
    // Dismissed an hour ago: nothing can pop up, so no query.
    expect(needsOpenedScreens(editor, new Date("2026-11-03T11:00:00Z"), created, now, entries)).toBe(false);
    // Only everyone-cards are new.
    expect(needsOpenedScreens(editor, new Date("2026-10-31T12:00:00Z"), created, now, [entries[1]])).toBe(false);
  });

  it("matches a screen, its query variants, and with /* everything under it", () => {
    expect(usesAnyScreen(["/[brand]/content/[id]?tab=cross-post"], ["/[brand]/content/[id]"])).toBe(true);
    // The Content list is not the post page.
    expect(usesAnyScreen(["/[brand]/content/[id]"], ["/[brand]/content"])).toBe(false);
    expect(usesAnyScreen(["/[brand]/queue/x-quotables"], ["/[brand]/queue"])).toBe(false);
    expect(usesAnyScreen(["/[brand]/queue/x-quotables"], ["/[brand]/queue/*"])).toBe(true);
    expect(usesAnyScreen(["/[brand]/queue"], ["/[brand]/queue/*"])).toBe(true);
    expect(usesAnyScreen(["/[brand]/queuex"], ["/[brand]/queue/*"])).toBe(false);
    expect(usesAnyScreen(["modal:clip-editor"], ["modal:clip-editor"])).toBe(true);
  });

  it("every usersOf on a real card is a screen the app records", () => {
    for (const e of WHATS_NEW) {
      for (const s of e.audience?.usersOf ?? []) {
        expect(s, e.id).toMatch(/^(\/|[a-z-]+:)/);
      }
    }
  });
});
