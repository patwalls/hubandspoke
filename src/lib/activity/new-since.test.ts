import { describe, expect, it } from "vitest";
import { lastLookAt, newSinceLabel, newSinceLastLook, stampLook, type FeedEntry } from "./new-since";

const ME = "u-me";
const entries: FeedEntry[] = [
  { id: "c1", kind: "comment", createdAt: "2026-11-30T10:00:00Z", isMine: false },
  { id: "e1", kind: "event", createdAt: "2026-11-30T11:00:00Z", user: { id: "u-curator" } },
  { id: "c2", kind: "comment", createdAt: "2026-11-30T12:00:00Z", isMine: true },
  { id: "e2", kind: "event", createdAt: "2026-11-30T12:30:00Z", user: { id: ME } },
  { id: "e3", kind: "event", createdAt: "2026-11-30T13:00:00Z", user: null },
  { id: "c3", kind: "comment", createdAt: "2026-11-30T14:00:00Z", isMine: false },
];

describe("newSinceLastLook", () => {
  it("marks nothing on a first look", () => {
    expect(newSinceLastLook(entries, null, ME).size).toBe(0);
  });

  it("marks what others added after the last look, never your own", () => {
    const ids = newSinceLastLook(entries, "2026-11-30T10:30:00Z", ME);
    expect([...ids]).toEqual(["e1", "e3", "c3"]);
  });

  it("an entry stamped exactly at the last look was already seen", () => {
    expect([...newSinceLastLook(entries, "2026-11-30T13:00:00Z", ME)]).toEqual(["c3"]);
  });

  it("without a viewer id, events still count (comments use isMine)", () => {
    expect([...newSinceLastLook(entries, "2026-11-30T12:00:00Z", null)]).toEqual(["e2", "e3", "c3"]);
  });
});

describe("stampLook / lastLookAt", () => {
  it("round-trips a look and reads garbage as never", () => {
    const raw = stampLook(null, "p1", "2026-11-30T10:00:00Z");
    expect(lastLookAt(raw, "p1")).toBe("2026-11-30T10:00:00Z");
    expect(lastLookAt(raw, "p2")).toBeNull();
    expect(lastLookAt("not json", "p1")).toBeNull();
    expect(lastLookAt('["x"]', "p1")).toBeNull();
  });

  it("never moves a look backwards (a slow tab can't un-read a post)", () => {
    const raw = stampLook(null, "p1", "2026-11-30T12:00:00Z");
    expect(lastLookAt(stampLook(raw, "p1", "2026-11-30T09:00:00Z"), "p1")).toBe("2026-11-30T12:00:00Z");
  });

  it("keeps only the most recent looks", () => {
    let raw: string | null = null;
    for (let i = 0; i < 5; i++) raw = stampLook(raw, `p${i}`, `2026-11-30T1${i}:00:00Z`, 3);
    expect(lastLookAt(raw, "p0")).toBeNull();
    expect(lastLookAt(raw, "p1")).toBeNull();
    expect(lastLookAt(raw, "p4")).toBe("2026-11-30T14:00:00Z");
  });
});

describe("newSinceLabel", () => {
  it("says nothing when nothing is new", () => {
    expect(newSinceLabel(0)).toBeNull();
    expect(newSinceLabel(3)).toBe("3 new");
  });
});
