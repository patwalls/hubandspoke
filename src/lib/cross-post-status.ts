/**
 * The status a new cross-post is created in (POST /api/production-items/[id]/cross-post).
 *
 * - Drive-by create (the per-item submenu: no `assign`, no editor) → "Idea".
 * - Queue / picker create (`assign` or an editor picked) → "Ready To Publish":
 *   same content, another channel, nothing to edit.
 * - …unless the channel was marked "needs an edit" in the picker → "Assigned",
 *   so it lands on the editor's plate instead of the publish list (the Shorts
 *   a curator used to open and move to Assigned by hand, one by one).
 *   `needsEdit` without an assignment means nothing: a drive-by Idea stays an Idea.
 */
export type CrossPostCreateStatus = "Idea" | "Ready To Publish" | "Assigned";

export function crossPostCreateStatus(input: {
  assign: boolean;
  hasEditorOverride: boolean;
  needsEdit: boolean;
}): CrossPostCreateStatus {
  const queueDriven = input.assign || input.hasEditorOverride;
  if (!queueDriven) return "Idea";
  return input.needsEdit ? "Assigned" : "Ready To Publish";
}
