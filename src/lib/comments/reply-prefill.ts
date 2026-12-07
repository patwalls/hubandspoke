/**
 * "Reply to <first name>" on a comment (mentions-land M2): the comment box
 * gets "@<them> " so the answer reaches them as a mention (bell + email),
 * the way the team already talks on a post — most human comments carry an
 * @mention. Pure, so the rules are tested.
 *
 * Arriving from a mention link (#comment-<id>), the action shows on that
 * comment without hovering; on every other comment it shows on hover.
 */

import { extractMentionUserIds } from "./extract-mentions";
import { isEditorEmpty } from "./editor-empty";
import { mentionPrefillHtml } from "@/lib/handoff/hand-in-mention";

export const COMMENT_REPLY_MARK = "content:comment-reply";
/** The reply came from the comment a mention link landed on. */
export const COMMENT_REPLY_ARRIVED_MARK = "content:comment-reply:arrived";

export interface ReplyPerson {
  id: string;
  name: string;
}

/**
 * Who a reply to this comment would mention, or null when there's no one to
 * answer: your own comment, a comment from someone without an account here
 * (a Notion import), or one that hasn't saved yet.
 */
export function replyTarget(c: {
  id: string;
  isMine: boolean;
  user: { id: string; name: string | null; email: string } | null;
}): ReplyPerson | null {
  if (c.isMine || !c.user || c.id.startsWith("temp-")) return null;
  const name = c.user.name?.trim() || c.user.email.split("@")[0];
  return { id: c.user.id, name };
}

/** "Reply to Rita" — first name only. */
export function replyLabel(person: ReplyPerson): string {
  return `Reply to ${person.name.split(/\s+/)[0]}`;
}

/**
 * The box after clicking Reply: empty → "@<them> "; already mentions them →
 * unchanged (a second click doesn't stack mentions); half-written → the
 * mention goes in front, so what you typed is kept.
 */
export function replyDraft(draft: string, person: ReplyPerson): string {
  if (isEditorEmpty(draft)) return mentionPrefillHtml(person);
  if (extractMentionUserIds(draft).includes(person.id.toLowerCase())) return draft;
  const mention = mentionPrefillHtml(person).replace(/^<p>|<\/p>$/g, "");
  if (draft.startsWith("<p>")) return `<p>${mention}${draft.slice(3)}`;
  return `<p>${mention}</p>${draft}`;
}
