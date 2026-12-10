// Sort a batch of a brand's posts into its formats with Haiku — the AI half
// of "Suggest formats" (rules and prompt shape in @/lib/formats/bulk-suggest).
// One pinned tool, fail-soft `{ ok: false }` like derivative-hook.ts: a failed
// batch leaves its posts unsorted for the next run.
import Anthropic from "@anthropic-ai/sdk";
import { meteredAnthropic } from "@/lib/llm/metered";
import {
  buildClassifyPrompt,
  parseClassifyAnswer,
  type ClassifyFormat,
  type ClassifyPick,
  type ClassifyPost,
} from "@/lib/formats/bulk-suggest";

const MODEL = "claude-haiku-5-5";

const SYSTEM = `You sort a content team's published posts into the brand's formats.

A format is a repeatable kind of post the team makes (a podcast clip with a hook on Shorts, the full episode on YouTube, a quote tweet anchored to a clip, a carousel). Each format comes with the start of its Skill (the brief for making it) and posts already in it, with their post type and account.

For each numbered post, pick the ONE format it is an example of, or null when none fits.

How to decide
- First the kind of post: a full episode vs a short vertical clip vs a quote tweet with a clip vs a carousel vs a text-only post. Post type and account say most of it; the title and caption say the rest.
- Then the format that makes that kind of post. A format runs on several platforms: its examples on Instagram Reels also speak for the same clip on YouTube Shorts, TikTok or Facebook. A format with no posts yet still counts when its name or Skill describes the post ("YouTube Long Form" for a full video on the YouTube channel).
- A format made on a person's own account fits that account's posts, not the brand account's, unless nothing else does.
- null when no format makes that kind of post: a text-only update when every format is a video or carousel, a meme, a repost, an ad, a poll. When two formats fit equally, pick the one whose examples look most like the post.

"why" is under 15 words a teammate reads, naming what gave it away ("Full episode on the YouTube channel"). No "why" for null.

Always call return_formats exactly once, with one entry per post.`;

const TOOL: Anthropic.Tool = {
  name: "return_formats",
  description: "Return the format for every numbered post (null when none fits).",
  input_schema: {
    type: "object" as const,
    properties: {
      picks: {
        type: "array",
        items: {
          type: "object",
          properties: {
            index: { type: "integer", description: "The post's number." },
            format: {
              type: ["string", "null"],
              description: "The format's exact name, or null when none fits.",
            },
            why: { type: ["string", "null"], description: "One short sentence; null when format is null." },
          },
          required: ["index", "format"],
        },
      },
    },
    required: ["picks"],
  },
};

export type ClassifyResult =
  | { ok: true; picks: ClassifyPick[] }
  | { ok: false; failure: string };

export async function classifyPostFormats(args: {
  formats: ReadonlyArray<ClassifyFormat>;
  posts: ReadonlyArray<ClassifyPost>;
  client?: Anthropic;
  signal?: AbortSignal;
}): Promise<ClassifyResult> {
  if (args.posts.length === 0 || args.formats.length === 0) return { ok: true, picks: [] };
  const client = args.client ?? meteredAnthropic("formats/bulk-suggest");
  let response: Anthropic.Message;
  try {
    response = await client.messages.create(
      {
        model: MODEL,
        // ~40 tokens per pick; room to spare so the answer is never cut off
        // mid-array (a cut answer parses as no picks at all).
        max_tokens: 400 + args.posts.length * 80,
        system: SYSTEM,
        tools: [TOOL],
        tool_choice: { type: "tool", name: TOOL.name },
        messages: [{ role: "user", content: buildClassifyPrompt(args) }],
      },
      { signal: args.signal },
    );
  } catch (err) {
    return { ok: false, failure: err instanceof Error ? err.message : String(err) };
  }
  if (response.stop_reason === "max_tokens") return { ok: false, failure: "answer cut off (max_tokens)" };
  const block = response.content.find((b) => b.type === "tool_use" && b.name === TOOL.name);
  if (!block || block.type !== "tool_use") return { ok: false, failure: "no tool call" };
  return {
    ok: true,
    picks: parseClassifyAnswer(block.input, {
      postCount: args.posts.length,
      formatNames: args.formats.map((f) => f.name),
    }),
  };
}
