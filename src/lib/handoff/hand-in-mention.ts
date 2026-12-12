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

/** How many of your latest hand-in notes are compared, and how many must say
 *  the same thing (links and mentions aside) before it's offered. */
export const USUAL_NOTE_LOOKBACK = 5;
export const USUAL_NOTE_MIN_REPEATS = 3;
const USUAL_NOTE_MAX_LEN = 80;

function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

/**
 * A note's own words: mentions, links (anchors and bare URLs) and markup
 * removed, whitespace collapsed. Structural only — the text is compared for
 * exact repeats, never read for meaning.
 */
export function noteWords(body: string): string {
  return decodeEntities(
    body
      .replace(/<span[^>]*data-type="mention"[^>]*>[^<]*<\/span>/gi, " ")
      .replace(/<a\b[^>]*>[^<]*<\/a>/gi, " ")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The words you write on every hand-in ("Review & publish."): the newest
 * note's words, when at least USUAL_NOTE_MIN_REPEATS of your last
 * USUAL_NOTE_LOOKBACK hand-in notes say exactly that (case aside). Null when
 * your notes vary, are long, or are only a mention and a link. `notes` are
 * newest first.
 */
export function pickUsualHandInNote(notes: HandInNote[]): string | null {
  const words = notes.slice(0, USUAL_NOTE_LOOKBACK).map((n) => noteWords(n.body));
  const newest = words[0];
  if (!newest || newest.length > USUAL_NOTE_MAX_LEN) return null;
  const same = words.filter((w) => w.toLowerCase() === newest.toLowerCase()).length;
  return same >= USUAL_NOTE_MIN_REPEATS ? newest : null;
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
 * renderHTML) followed by a space — and your usual words when you have them
 * (pickUsualHandInNote) — so typing (or pasting the link) carries straight on.
 */
export function mentionPrefillHtml(
  person: { id: string; name: string },
  note?: string | null,
  /** Where the clip's picked cover plays ("0:02", cover.ts coverTimecode):
   *  the note says it so the reviewer needn't ask and the editor needn't type it. */
  coverAt?: string | null,
): string {
  const label = escapeHtml(person.name);
  // A plain trailing space is trimmed when the editor parses the HTML, and
  // the pasted link would stick to the words ("publish.https://…"); a
  // non-breaking space survives.
  const said = [note, coverAt ? `Cover: ${coverAt}.` : null].filter(Boolean).join(" ");
  const words = said ? `${escapeHtml(said)}&nbsp;` : "";
  return `<p><span class="mention" data-type="mention" data-id="${escapeHtml(person.id)}" data-label="${label}">@${label}</span> ${words}</p>`;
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
