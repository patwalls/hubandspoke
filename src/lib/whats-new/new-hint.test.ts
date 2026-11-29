import { describe, expect, it } from "vitest";
import {
  HINT_MAX_AGE_MS,
  HINT_MAX_SIGHTINGS,
  HINT_SIGHTING_GAP_MS,
  parseHints,
  recordSighting,
  recordUse,
  shouldShowHint,
  type HintState,
} from "./new-hint";

const SHIPPED = "2026-11-21T14:00:00Z";
const T0 = Date.parse(SHIPPED) + 60 * 60 * 1000;
const ID = "2026-11-21-peek-approve";

function visit(state: HintState, at: number) {
  return recordSighting(state, ID, at).state;
}

describe("shouldShowHint", () => {
  it("shows a fresh card's pill to a browser that never saw it", () => {
    expect(shouldShowHint({}, ID, SHIPPED, T0)).toBe(true);
  });

  it("never shows for an unknown card or one without a ship date", () => {
    expect(shouldShowHint({}, ID, undefined, T0)).toBe(false);
    expect(shouldShowHint({}, ID, "not a date", T0)).toBe(false);
  });

  it("stops once the feature is two weeks old, seen or not", () => {
    const shipped = Date.parse(SHIPPED);
    expect(shouldShowHint({}, ID, SHIPPED, shipped + HINT_MAX_AGE_MS - 1)).toBe(true);
    expect(shouldShowHint({}, ID, SHIPPED, shipped + HINT_MAX_AGE_MS + 1)).toBe(false);
  });

  it("doesn't show a card stamped in the future (clock skew, typo)", () => {
    expect(shouldShowHint({}, ID, "2099-01-01T00:00:00Z", T0)).toBe(false);
  });

  it("steps away after the last allowed visit, but not in the middle of it", () => {
    let s: HintState = {};
    let t = T0;
    for (let i = 0; i < HINT_MAX_SIGHTINGS; i++) {
      expect(shouldShowHint(s, ID, SHIPPED, t)).toBe(true);
      s = visit(s, t);
      t += HINT_SIGHTING_GAP_MS + 1;
    }
    // Same visit as the last sighting (a re-render, another row): still there.
    const last = s[ID].lastAt;
    expect(shouldShowHint(s, ID, SHIPPED, last + 1000)).toBe(true);
    // The next visit: gone.
    expect(shouldShowHint(s, ID, SHIPPED, last + HINT_SIGHTING_GAP_MS + 1)).toBe(false);
  });

  it("is gone for good once the control was used", () => {
    const s = recordUse(visit({}, T0), ID, T0 + 5);
    expect(shouldShowHint(s, ID, SHIPPED, T0 + 10)).toBe(false);
    expect(shouldShowHint(recordUse({}, ID, T0), ID, SHIPPED, T0)).toBe(false);
  });
});

describe("recordSighting", () => {
  it("counts one sighting per visit, however many times it renders", () => {
    let s: HintState = {};
    const a = recordSighting(s, ID, T0);
    expect(a.newVisit).toBe(true);
    s = a.state;
    const b = recordSighting(s, ID, T0 + 60_000);
    expect(b.newVisit).toBe(false);
    expect(b.state[ID].seen).toBe(1);
    // The gap is measured from the latest sighting, so a long session is one visit.
    const c = recordSighting(b.state, ID, T0 + 60_000 + HINT_SIGHTING_GAP_MS - 1);
    expect(c.state[ID].seen).toBe(1);
    const d = recordSighting(c.state, ID, c.state[ID].lastAt + HINT_SIGHTING_GAP_MS);
    expect(d.newVisit).toBe(true);
    expect(d.state[ID].seen).toBe(2);
  });

  it("keeps the used flag", () => {
    const s = recordSighting(recordUse({}, ID, T0), ID, T0 + HINT_SIGHTING_GAP_MS * 2).state;
    expect(s[ID].used).toBe(true);
  });
});

describe("parseHints", () => {
  it("drops garbage instead of throwing", () => {
    expect(parseHints(null)).toEqual({});
    expect(parseHints("{nope")).toEqual({});
    expect(parseHints("[1,2]")).toEqual({});
    expect(parseHints(JSON.stringify({ a: { seen: "x", lastAt: 1 }, b: null, c: { seen: 2, lastAt: 5, used: true } }))).toEqual({
      c: { seen: 2, lastAt: 5, used: true },
    });
  });
});

describe("HINT_CARDS", () => {
  it("every pill names a card that exists and has a ship date", async () => {
    const { HINT_CARDS } = await import("./hint-ids");
    const { WHATS_NEW } = await import("./entries");
    for (const id of Object.values(HINT_CARDS)) {
      expect(WHATS_NEW.find((e) => e.id === id)?.shippedAt, id).toBeTruthy();
    }
  });
});
