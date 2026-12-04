/**
 * The comment box after a move to Review starts with "@<who you hand this
 * brand's posts to> ". Pure, so the rules are tested.
 *
 * Moving a post to Review is how the team hands work in, and the note comes
 * with it: 77 of 92 moves to Review in 30 days (to 2026-12-04) had the
 * mover's own comment within 15 minutes, across four people, and most open
 * with the same @mention every time (an outside editor's daily
 * "@<curator> Review & publish + Studio link"; the curator's bare "@<producer>").
 * They pick the status from the chip first and write the note second, so the
 * composer's "Comment & send to review" (which wants the note first) went
 * unused. This meets them in their order: the move lands, the box is ready.
 *
 * Who: the person YOU mentioned in your most recent hand-in note on this
 * brand (a comment you posted within 15 minutes of your own move to Review on
 * the same post). Your history, not a guess from roles: the same person hands
 * different brands to different reviewers.
 */

import { extractMentionUserIds } from "@/lib/comments/extract-mentions";
import type { Handoff, HandoffPerson } from "./pick";

export interface HandInNote {
  /** Comment HTML. */
  body: string;
}

/**
 * The first person mentioned (not yourself) in your most recent hand-in note
 * that mentions anyone. `notes` are newest first.
 */
export function pickHandInMention(notes: HandInNote[], me: string): string | null {
  const self = me.toLowerCase();
  for (const note of notes) {
    const id = extractMentionUserIds(note.body).find((m) => m !== self);
    if (id) return id;
  }
  return null;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * The comment editor's own mention markup (see comment-editor.tsx's Mention
 * renderHTML) followed by a space, so typing carries straight on.
 */
export function mentionPrefillHtml(person: { id: string; name: string }): string {
  const label = escapeHtml(person.name);
  return `<p><span class="mention" data-type="mention" data-id="${escapeHtml(person.id)}" data-label="${label}">@${label}</span> </p>`;
}

/** True when the box still holds exactly the prefill (nothing typed yet). */
export function isUntouchedPrefill(draft: string, prefill: string): boolean {
  const norm = (s: string) => s.replace(/&nbsp;| /g, " ").replace(/\s+/g, " ").replace(/ <\/p>$/, "</p>").trim();
  return norm(draft) === norm(prefill);
}

/**
 * The "Send to review → <name>" / "Hand to <name> for review" button: the
 * note starts with "@<the person you just handed it to> ". You picked them on
 * the button, so no history is needed. Approvals and assigns hand work BACK
 * (their note lives in the composer), so they get no prefill.
 */
export function buttonHandInMention(
  handoff: Handoff | null,
  handedToId: string,
): HandoffPerson | null {
  if (!handoff || (handoff.kind !== "send-to-review" && handoff.kind !== "name-reviewer")) return null;
  return [handoff.person, ...handoff.others].find((p) => p.id === handedToId) ?? null;
}
