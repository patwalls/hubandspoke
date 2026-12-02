import { describe, expect, it } from "vitest";
import { momentKey } from "./keys";

describe("momentKey", () => {
  it("walks the queue with the arrows and J / K", () => {
    expect(momentKey({ key: "ArrowDown" })).toBe("next");
    expect(momentKey({ key: "j" })).toBe("next");
    expect(momentKey({ key: "J" })).toBe("next");
    expect(momentKey({ key: "ArrowUp" })).toBe("prev");
    expect(momentKey({ key: "k" })).toBe("prev");
  });

  it("opens the editor on Enter — unless Enter is pressing a focused button or link", () => {
    expect(momentKey({ key: "Enter", targetTag: "DIV" })).toBe("open");
    expect(momentKey({ key: "Enter", targetTag: "VIDEO" })).toBe("open");
    expect(momentKey({ key: "Enter", targetTag: "BUTTON" })).toBeNull();
    expect(momentKey({ key: "Enter", targetTag: "a" })).toBeNull();
  });

  it("leaves shortcuts with a modifier, and typing in a field, alone", () => {
    expect(momentKey({ key: "ArrowDown", metaKey: true })).toBeNull();
    expect(momentKey({ key: "j", ctrlKey: true })).toBeNull();
    expect(momentKey({ key: "k", altKey: true })).toBeNull();
    expect(momentKey({ key: "j", targetTag: "INPUT" })).toBeNull();
    expect(momentKey({ key: "Enter", targetTag: "textarea" })).toBeNull();
  });

  it("ignores every other key (space still plays / pauses the video)", () => {
    expect(momentKey({ key: " " })).toBeNull();
    expect(momentKey({ key: "ArrowLeft" })).toBeNull();
    expect(momentKey({ key: "Escape" })).toBeNull();
  });
});
