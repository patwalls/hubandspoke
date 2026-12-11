/**
 * Does this comment ask for a new on-screen title, and which one?
 * (titles-learn M2.)
 *
 * The brand reviewer on the busiest retitling format asks in comments, in
 * many shapes: "Could we update the title to this: …", "Let's update title
 * to this: …", "Could we change the title card to this? "…"", often with
 * thanks and "All set after this" around it. Other comments mention the
 * title without asking for new words ("move the title card above", "the
 * current title card works", an editor offering two options). Free text →
 * an LLM reads it (repo rule: no regex on what people wrote).
 *
 * Haiku + one pinned tool, fail-soft `{ ok: false, failure }` like
 * `draft-algorithm/derivative-hook.ts`. The caller caches the answer on the
 * comment, so each comment is read once.
 */
import Anthropic from "@anthropic-ai/sdk";
import { meteredAnthropic } from "@/lib/llm/metered";
import { cleanRequestedTitle } from "@/lib/clip-editor/requested-title";

const MODEL = "claude-haiku-5-5";
export const TITLE_REQUEST_READER = `${MODEL}:title-request:v1`;

/** Comments are short; a long one is cut, the ask is near the top. */
const MAX_COMMENT_CHARS = 2_000;

export type TitleRequestResult =
  | { ok: true; title: string | null }
  | { ok: false; failure: { reason: "llm-error"; message: string } | { reason: "llm-empty" } };

const SYSTEM = `You read one comment left on a short video clip's review page. The clip has a title card: short text shown on screen.

Decide whether the comment asks for the on-screen title to be changed to SPECIFIC NEW WORDS that the comment spells out.

Yes when it gives the exact new title — "Could we update the title to this: X", "Let's change the title card to: X", "Title should be X", "Use X as the title".
No when it:
- talks about the title without giving new words (move it, resize it, keep it on longer, fix grammar, "the current title works");
- offers options or asks which one is preferred;
- asks for a change to captions, the description or anything that isn't the on-screen title.

When yes, return the new title EXACTLY as the comment wrote it — same words, capitalization, punctuation and numbers. Leave out the words around it ("Could we update the title to this:", thanks, "All set after this"). Do not tidy or improve it.

Always call return_title_request exactly once.`;

const TOOL: Anthropic.Tool = {
  name: "return_title_request",
  description: "Say whether the comment asks for a specific new on-screen title, and give that title verbatim.",
  input_schema: {
    type: "object" as const,
    properties: {
      asksForNewTitle: {
        type: "boolean",
        description: "True only when the comment spells out the exact new on-screen title it wants.",
      },
      title: {
        type: ["string", "null"],
        description: "The new title exactly as written in the comment, without the words around it. Null when asksForNewTitle is false.",
      },
    },
    required: ["asksForNewTitle", "title"],
  },
};

export async function readTitleRequest(args: {
  /** The comment as plain text. */
  comment: string;
  /** What the clip shows on screen now, so "keep the current title" reads
   *  as no change. Null when unknown. */
  currentTitle: string | null;
  client?: Anthropic;
}): Promise<TitleRequestResult> {
  const client = args.client ?? meteredAnthropic("title-request");
  const user = [
    args.currentTitle ? `Title on screen now: "${args.currentTitle}"` : `Title on screen now: (unknown)`,
    ``,
    `Comment:`,
    args.comment.slice(0, MAX_COMMENT_CHARS),
  ].join("\n");
  try {
    const res = await client.messages.create({
      model: MODEL,
      max_tokens: 300,
      system: SYSTEM,
      tools: [TOOL],
      tool_choice: { type: "tool", name: TOOL.name },
      messages: [{ role: "user", content: user }],
    });
    const block = res.content.find((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
    if (!block) return { ok: false, failure: { reason: "llm-empty" } };
    return { ok: true, title: titleFromToolInput(block.input, args.currentTitle) };
  } catch (err) {
    return { ok: false, failure: { reason: "llm-error", message: err instanceof Error ? err.message : String(err) } };
  }
}

/** The tool answer → the title to offer, or null. Asking for the title that
 *  is already on screen is not a request. */
export function titleFromToolInput(input: unknown, currentTitle: string | null): string | null {
  const i = (input ?? {}) as { asksForNewTitle?: unknown; title?: unknown };
  if (i.asksForNewTitle !== true) return null;
  const title = cleanRequestedTitle(i.title);
  if (!title) return null;
  if (currentTitle && title.replace(/\s+/g, " ").trim() === currentTitle.replace(/\s+/g, " ").trim()) return null;
  return title;
}
