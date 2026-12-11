/**
 * Other on-screen titles for one clip, written on demand (titles-learn M3).
 *
 * New clip ideas on a retitling format get their other titles in the hook
 * writer's own call (hook-v9, `otherTitles`). Ideas written before that have
 * none, so the clip editor's "Other titles" asks for them once: this writes
 * them from the section's own words, the AI title and the hook, and the
 * format's recent "AI title → shipped title" pairs (so they read like the
 * titles the team ships). Haiku + one pinned tool, fail-soft.
 */
import Anthropic from "@anthropic-ai/sdk";
import { meteredAnthropic } from "@/lib/llm/metered";
import { MAX_TITLE_CHARS, TITLE_OPTIONS, cleanTitleOptions, type HookRewrite } from "@/lib/clip-editor/hook-rewrites";

const MODEL = "claude-haiku-5-5";
export const TITLE_OPTIONS_WRITER = `${MODEL}:title-options:v1`;

/** The section's words are enough to find its facts; a long one is cut. */
const MAX_SECTION_CHARS = 8_000;

export type TitleOptionsResult =
  | { ok: true; titles: string[] }
  | { ok: false; failure: { reason: "llm-error"; message: string } | { reason: "llm-empty" } };

const SYSTEM = `You write short on-screen titles for a vertical video clip. The title card sits over the clip and tells the viewer what they're about to learn.

Write ${TITLE_OPTIONS} titles for THIS clip, each a different angle (the number or result, the problem, the payoff, a surprising detail). Rules:
- 3–8 words, under ${MAX_TITLE_CHARS} characters. No emoji, no hashtags, no trailing colon.
- Only facts the clip's words say. Never invent a number, name or result.
- Not the current title, and not each other reworded.
- When the team's shipped titles are shown, write the way THEY read — their capitalization, length, and the kind of title they are.

Always call return_titles exactly once.`;

const TOOL: Anthropic.Tool = {
  name: "return_titles",
  description: `Return ${TITLE_OPTIONS} on-screen titles for the clip.`,
  input_schema: {
    type: "object" as const,
    properties: {
      titles: { type: "array", items: { type: "string" }, description: `${TITLE_OPTIONS} titles, each a different angle.` },
    },
    required: ["titles"],
  },
};

export async function writeTitleOptions(args: {
  /** What is said in the clip's section. */
  sectionText: string;
  /** The idea's AI title — the one on screen to start with. */
  currentTitle: string;
  /** The idea's narrator hook (what the clip is about, in one line). */
  hook: string;
  /** This format's recent title pairs (titles-learn M1). */
  pairs: HookRewrite[];
  client?: Anthropic;
}): Promise<TitleOptionsResult> {
  const client = args.client ?? meteredAnthropic("title-options");
  const titlePairs = args.pairs.filter((p) => p.kind === "title");
  const user = [
    ...(titlePairs.length
      ? [
          `Titles the team changed before posting (AI title → shipped title):`,
          ...titlePairs.map((p) => `- "${p.ai}" → "${p.shipped}"`),
          ``,
        ]
      : []),
    `Current title: "${args.currentTitle}"`,
    `What the clip is about: ${args.hook}`,
    ``,
    `The clip's words:`,
    args.sectionText.slice(0, MAX_SECTION_CHARS),
  ].join("\n");
  try {
    const res = await client.messages.create({
      model: MODEL,
      max_tokens: 400,
      system: SYSTEM,
      tools: [TOOL],
      tool_choice: { type: "tool", name: TOOL.name },
      messages: [{ role: "user", content: user }],
    });
    const block = res.content.find((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
    const titles = cleanTitleOptions((block?.input as { titles?: unknown } | undefined)?.titles, args.currentTitle);
    if (!titles) return { ok: false, failure: { reason: "llm-empty" } };
    return { ok: true, titles };
  } catch (err) {
    return { ok: false, failure: { reason: "llm-error", message: err instanceof Error ? err.message : String(err) } };
  }
}
