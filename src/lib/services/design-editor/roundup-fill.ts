/**
 * The AI half of a ROUNDUP design (New → a design post → Roundup,
 * 2026-12): a post with no single pillar video. It lists businesses
 * from many of the brand's videos, picked by TOPIC across the whole archive
 * ("boring software businesses" → Postiz $143K, GojiberryAI ~$30K, …), and
 * fills the format's template one business per row (the "Google Sheets UI"
 * format's sheets-roundup preset).
 *
 * How: the model gets a catalog of every published long-form video of the
 * brand (title, date, the start of the description) and a `read_video`
 * tool that returns a video's description and the opening of its
 * transcript, where the founder says what they built and what it makes.
 * It reads the candidates, then calls `fill_design` (the single-video
 * fill's tool, fill-brief.ts, plus `sources`: the video behind each row).
 * The videos used are added to the editor's notes with their links.
 *
 * Videos only for now (Sam, 2026-12-03): no case studies. The newsletter
 * roundup's tools work on a date window; this one searches by topic.
 *
 * Opus 5.5, adaptive thinking, effort high, the same as the single-video fill.
 */
import Anthropic from "@anthropic-ai/sdk";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { meteredAnthropic } from "@/lib/llm/metered";
import { db } from "@/lib/db";
import { brands, formats, productionItems, transcripts } from "@/lib/db/schema";
import { getTranscriptForPrompt } from "@/lib/services/whisper-transcribe";
import type { DesignDoc } from "@/lib/design-editor/doc";
import { listSlots, type DesignFill } from "@/lib/design-editor/template-fill";
import { coerceFill, describeExemplars, describeSlots, FILL_DESIGN_TOOL, loadExemplars } from "./fill-brief";

/** `production_items.created_via` of a roundup post: how the draft knows to
 *  search the archive instead of reading one pillar video. */
export const ROUNDUP_CREATED_VIA = "design-roundup";

const MODEL = "claude-opus-5-5";
/** The catalog line's slice of the description: enough for "Misha built a
 *  peptide tracker and makes $50K/month", not the whole link list. */
const CATALOG_DESCRIPTION_CHARS = 240;
const READ_DESCRIPTION_CHARS = 1_500;
/** The opening of the transcript: the intro states the business and its revenue. */
const READ_TRANSCRIPT_CHARS = 12_000;
const MAX_VIDEOS_PER_READ = 8;
/** Videos read per post, across every read_video call. */
const MAX_READS = 30;
const MAX_TURNS = 12;

export interface RoundupVideo {
  /** Short handle the model uses ("v12"): cheaper than a UUID 350 times. */
  ref: string;
  productionItemId: string;
  title: string | null;
  publishedAt: string | null;
  description: string | null;
  url: string | null;
  hasTranscript: boolean;
}

export type RoundupFillResult =
  | { ok: true; fill: DesignFill; usage: { input: number; output: number }; sources: RoundupVideo[] }
  | { ok: false; failure: { reason: "no-item" | "no-slots" | "no-videos" | "llm-error" | "llm-no-tool-call"; message?: string } };

/** Every published long-form video of the brand, newest first. */
export async function loadRoundupCatalog(brand: string): Promise<RoundupVideo[]> {
  const published = sql`COALESCE(${productionItems.publishedAt}, ${productionItems.publishedDate}::timestamptz)`;
  const rows = await db
    .select({
      id: productionItems.id,
      title: productionItems.title,
      publishedAt: sql<string | null>`${published}`,
      description: productionItems.description,
      url: sql<string | null>`COALESCE(${productionItems.publishedLink}, ${productionItems.youtubeUrl})`,
      transcriptId: transcripts.id,
    })
    .from(productionItems)
    .leftJoin(transcripts, eq(transcripts.productionItemId, productionItems.id))
    .where(and(eq(productionItems.brand, brand), eq(productionItems.postType, "youtube_long"), eq(productionItems.status, "Published"), isNull(productionItems.deletedAt)))
    .orderBy(desc(published));
  return rows.map((r, i) => ({
    ref: `v${i + 1}`,
    productionItemId: r.id,
    title: r.title,
    publishedAt: r.publishedAt ? new Date(r.publishedAt).toISOString().slice(0, 10) : null,
    description: r.description,
    url: r.url,
    hasTranscript: r.transcriptId != null,
  }));
}

/** One line per video: ref, date, title, the start of the description. Pure; exported for tests. */
export function describeCatalog(videos: RoundupVideo[]): string {
  return videos
    .map((v) => {
      const desc = (v.description ?? "").replace(/\s+/g, " ").trim().slice(0, CATALOG_DESCRIPTION_CHARS);
      return `${v.ref} · ${v.publishedAt ?? "undated"} · ${v.title ?? "(untitled)"}${v.hasTranscript ? "" : " · NO TRANSCRIPT"}${desc ? ` — ${desc}` : ""}`;
    })
    .join("\n");
}

/** The refs the model named, as catalog videos: known ones only, each once, in its order. Pure; exported for tests. */
export function resolveSources(refs: unknown, videos: RoundupVideo[]): RoundupVideo[] {
  const byRef = new Map(videos.map((v) => [v.ref, v]));
  const seen = new Set<string>();
  const out: RoundupVideo[] = [];
  for (const r of Array.isArray(refs) ? refs : []) {
    const v = typeof r === "string" ? byRef.get(r.trim()) : undefined;
    if (!v || seen.has(v.ref)) continue;
    seen.add(v.ref);
    out.push(v);
  }
  return out;
}

/** The editor's notes: the model's lines, then the videos each row came from. Pure; exported for tests. */
export function notesWithSources(notes: string | undefined, sources: RoundupVideo[]): string | undefined {
  const lines = sources.map((v, i) => `${i + 1}. ${v.title ?? "(untitled)"}${v.url ? ` — ${v.url}` : ""}`);
  const block = lines.length ? `Videos used, by row:\n${lines.join("\n")}` : "";
  const out = [notes?.trim(), block].filter(Boolean).join("\n\n");
  return out || undefined;
}

export const roundupSystemPrompt = (brandLabel: string) => `You make ${brandLabel}'s ROUNDUP posts: one design that lists businesses from many of ${brandLabel}'s videos, by filling a DESIGN TEMPLATE. Each slot below is one thing in the design: its name, what it's for, the example text the template shows (match its length, case and style), and how much room it has.

You have a CATALOG of every published ${brandLabel} video (ref, date, title, the start of its description) and a read_video tool that returns a video's full description and the opening of its transcript, where the founder says what they built and what it makes.

HOW
1. Read the TOPIC. Find the catalog videos whose business fits it. No topic given: choose one a strong set of videos share, and say which in notes.
2. Open the candidates with read_video, several refs per call. Read every video you put in a row: a catalog line is not enough for a name or a number.
3. Call fill_design once, with sources = the ref behind each row, in row order.

RULES
- One business per row, each from a different video. Never the same business twice.
- Every name, description and number must be TRUE: from that video's transcript or description, as of the episode. Never invent or update a figure. Keep the founder's hedges ("about $30,000", "$16,000-$20,000", "close to $10,000").
- Fill every row when enough videos fit the topic. When fewer fit, leave the extra rows empty rather than stretch the topic, and say so in notes.
- Order the rows the way the slot hints say.
- Respect each slot's room: maxChars is a hard ceiling.
- Highlights: only where a slot lists allowed colours, and only exact substrings of that slot's text.
- caption: 1–3 short sentences in the brand's voice (the format's Skill and past captions say how), about the list as a whole.
- notes: 1–3 short lines for the editor (rows left empty and why, a number that was hard to pin down). Don't list the videos: Hub & Spoke adds them.
- Plain ASCII apostrophes and quotes.

Never answer in plain text. Finish by calling fill_design exactly once.`;

const READ_TOOL: Anthropic.Tool = {
  name: "read_video",
  description: `Open up to ${MAX_VIDEOS_PER_READ} catalog videos: each one's title, date, link, full description and the opening of its transcript.`,
  input_schema: {
    type: "object" as const,
    properties: { refs: { type: "array", items: { type: "string" }, description: "Catalog refs, e.g. [\"v12\", \"v40\"]." } },
    required: ["refs"],
  },
};

const ROUNDUP_FILL_TOOL: Anthropic.Tool = {
  ...FILL_DESIGN_TOOL,
  description: "Return a value for every slot of the template, the caption, notes for the editor, and the video behind each row.",
  input_schema: {
    ...FILL_DESIGN_TOOL.input_schema,
    properties: {
      ...(FILL_DESIGN_TOOL.input_schema.properties as Record<string, unknown>),
      sources: { type: "array", items: { type: "string" }, description: "The catalog ref of the video behind each row, in row order." },
    },
    required: ["values", "caption", "sources"],
  },
};

async function readVideos(refs: unknown, catalog: Map<string, RoundupVideo>, budget: { left: number }): Promise<string> {
  const list = (Array.isArray(refs) ? refs : []).filter((r): r is string => typeof r === "string").slice(0, MAX_VIDEOS_PER_READ);
  if (list.length === 0) return "No refs given.";
  const parts: string[] = [];
  for (const ref of list) {
    const v = catalog.get(ref.trim());
    if (!v) {
      parts.push(`## ${ref}\nNot in the catalog.`);
      continue;
    }
    if (budget.left <= 0) {
      parts.push(`## ${ref}\nRead limit reached (${MAX_READS} videos): fill the template with what you have.`);
      continue;
    }
    budget.left--;
    const t = v.hasTranscript ? await getTranscriptForPrompt(v.productionItemId) : null;
    const full = t ? t.fullText || t.segmentsMarkdown : "";
    parts.push(
      [
        `## ${v.ref} · ${v.publishedAt ?? "undated"} · ${v.title ?? "(untitled)"}`,
        v.url ? `Link: ${v.url}` : null,
        v.description?.trim() ? `Description:\n${v.description.trim().slice(0, READ_DESCRIPTION_CHARS)}` : null,
        full ? `Transcript (opening${full.length > READ_TRANSCRIPT_CHARS ? ", cut" : ""}):\n${full.slice(0, READ_TRANSCRIPT_CHARS)}` : "No transcript.",
      ]
        .filter(Boolean)
        .join("\n"),
    );
  }
  return parts.join("\n\n");
}

export async function generateRoundupFill(args: {
  productionItemId: string;
  template: DesignDoc;
  /** The post's topic (the New menu's angle): "boring software businesses". */
  topic: string | null;
  /** Regenerate's steer from the editor. */
  instruction?: string | null;
  client?: Anthropic;
}): Promise<RoundupFillResult> {
  const slots = listSlots(args.template);
  if (slots.length === 0) return { ok: false, failure: { reason: "no-slots", message: "The template has no AI slots" } };
  const [item] = await db
    .select({ id: productionItems.id, brand: productionItems.brand, format: productionItems.format })
    .from(productionItems)
    .where(eq(productionItems.id, args.productionItemId))
    .limit(1);
  if (!item?.brand) return { ok: false, failure: { reason: "no-item" } };

  const videos = await loadRoundupCatalog(item.brand);
  if (videos.length === 0) return { ok: false, failure: { reason: "no-videos", message: "this brand has no published videos to round up" } };
  const catalog = new Map(videos.map((v) => [v.ref, v]));

  const formatName = item.format ?? "";
  const [format] = await db.select({ skill: formats.instructions }).from(formats).where(and(eq(formats.brand, item.brand), eq(formats.name, formatName))).limit(1);
  const exemplars = await loadExemplars(item.brand, formatName, item.id);
  const [brandRow] = await db.select({ label: brands.label }).from(brands).where(eq(brands.slug, item.brand)).limit(1);

  const blocks: Anthropic.TextBlockParam[] = [];
  blocks.push({ type: "text", text: `## TOPIC\n${args.topic?.trim() ? args.topic.trim().slice(0, 1000) : "(none given: choose one)"}\n\nFormat: ${formatName}` });
  if (format?.skill?.trim()) blocks.push({ type: "text", text: `## FORMAT SKILL\n${format.skill.trim().slice(0, 4000)}` });
  if (exemplars.length) blocks.push({ type: "text", text: `## PAST POSTS OF THIS FORMAT (best first): match this voice\n${describeExemplars(exemplars)}` });
  blocks.push({ type: "text", text: `## SLOTS TO FILL\n${describeSlots(slots)}` });
  if (args.instruction?.trim()) blocks.push({ type: "text", text: `## INSTRUCTION FROM THE EDITOR (follow this)\n${args.instruction.trim().slice(0, 1000)}` });
  // The catalog is the bulk of every turn: cache it.
  blocks.push({ type: "text", text: `## CATALOG (${videos.length} videos, newest first)\n${describeCatalog(videos)}`, cache_control: { type: "ephemeral" } });
  blocks.push({ type: "text", text: "Find the videos for the topic, read them, then call fill_design." });

  const client = args.client ?? meteredAnthropic("design-editor/roundup-fill");
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: blocks }];
  const usage = { input: 0, output: 0 };
  const budget = { left: MAX_READS };
  let nudged = false;
  for (let turn = 0; turn < MAX_TURNS; turn++) {
    let response: Anthropic.Message;
    try {
      response = await client.messages.create({
        model: MODEL,
        max_tokens: 16000,
        thinking: { type: "adaptive" },
        output_config: { effort: "high" },
        system: roundupSystemPrompt(brandRow?.label ?? "the brand"),
        tools: [READ_TOOL, ROUNDUP_FILL_TOOL],
        tool_choice: { type: "auto" },
        messages,
      });
    } catch (err) {
      return { ok: false, failure: { reason: "llm-error", message: err instanceof Error ? err.message : String(err) } };
    }
    usage.input += response.usage.input_tokens;
    usage.output += response.usage.output_tokens;
    if (response.stop_reason === "refusal") return { ok: false, failure: { reason: "llm-error", message: "The model declined this request" } };
    if (response.stop_reason === "max_tokens") return { ok: false, failure: { reason: "llm-no-tool-call", message: "fill cut off at max_tokens" } };

    const calls = response.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
    const fillCall = calls.find((c) => c.name === "fill_design");
    if (fillCall) {
      const fill = coerceFill(fillCall.input, slots);
      if (fill) {
        const sources = resolveSources((fillCall.input as { sources?: unknown }).sources, videos);
        console.info(`[roundup-fill] item=${item.id} turns=${turn + 1} read=${MAX_READS - budget.left} sources=${sources.length}`);
        return { ok: true, fill: { ...fill, notes: notesWithSources(fill.notes, sources) }, usage, sources };
      }
    }
    messages.push({ role: "assistant", content: response.content });
    if (calls.length === 0) {
      if (nudged) return { ok: false, failure: { reason: "llm-no-tool-call" } };
      nudged = true;
      messages.push({ role: "user", content: "Your reply called no tool. Read the videos you need with read_video, then call fill_design." });
      continue;
    }
    const results: Anthropic.ToolResultBlockParam[] = [];
    for (const c of calls) {
      if (c.name === "read_video") results.push({ type: "tool_result", tool_use_id: c.id, content: await readVideos((c.input as { refs?: unknown }).refs, catalog, budget) });
      else results.push({ type: "tool_result", tool_use_id: c.id, is_error: true, content: "Nothing usable: no slot received a value. Call fill_design again with a value for every row you can fill." });
    }
    messages.push({ role: "user", content: results });
  }
  return { ok: false, failure: { reason: "llm-no-tool-call", message: `no fill after ${MAX_TURNS} turns` } };
}
