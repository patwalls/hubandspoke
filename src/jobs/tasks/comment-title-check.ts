// Worker-only: read one comment for a requested clip title (titles-learn M2).
// Enqueued (jobKey `comment-title-check:<commentId>`) when a comment is posted
// or edited. Only comments on clips the in-app editor rendered reach the
// model (Haiku, one call); the answer is cached on the comment, so a retried
// or repeated job is a no-op. See docs/automation.md → comment-title-check.
import type { Task } from "graphile-worker";
import { checkCommentTitleRequest } from "@/lib/services/clip-editor/title-requests";

export interface CommentTitleCheckPayload {
  commentId: string;
}

export const commentTitleCheckTask: Task = async (rawPayload, helpers) => {
  const { commentId } = rawPayload as CommentTitleCheckPayload;
  const result = await checkCommentTitleRequest(commentId);
  helpers.logger.info(`comment-title-check: ${commentId} ${result}`);
};
