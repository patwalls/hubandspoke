import { describe, expect, it } from "vitest";
import { crossPostCreateStatus } from "./cross-post-status";

describe("crossPostCreateStatus", () => {
  it("a picker cross-post lands ready to publish", () => {
    expect(crossPostCreateStatus({ assign: true, hasEditorOverride: true, needsEdit: false })).toBe("Ready To Publish");
  });

  it("a channel marked 'needs an edit' lands Assigned to its editor", () => {
    expect(crossPostCreateStatus({ assign: true, hasEditorOverride: true, needsEdit: true })).toBe("Assigned");
    expect(crossPostCreateStatus({ assign: false, hasEditorOverride: true, needsEdit: true })).toBe("Assigned");
  });

  it("a drive-by create stays an Idea even if needsEdit is sent", () => {
    expect(crossPostCreateStatus({ assign: false, hasEditorOverride: false, needsEdit: true })).toBe("Idea");
    expect(crossPostCreateStatus({ assign: false, hasEditorOverride: false, needsEdit: false })).toBe("Idea");
  });
});
