/**
 * "Other titles" in the clip editor (titles-learn M3): the stored ones, or —
 * for an idea written before the hook writer returned them (hook-v9) —
 * written once on demand and stored on `clip_ideas.title_options`.
 *
 * Only ideas with a short AI title (`on_screen_title`, retitling formats)
 * get other titles; for the rest the hook is what's on screen and there's
 * nothing to offer. Idempotent: stored options are returned as they are.
 */
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { clipIdeas, productionItems, transcripts } from "@/lib/db/schema";
import { writeTitleOptions, type TitleOptionsResult } from "@/lib/title-options-agent";
import { loadHookRewrites } from "./hook-rewrites";

type Writer = typeof writeTitleOptions;

export type TitleOptionsLoad =
  | { ok: true; titles: string[]; written: boolean }
  /** no_title: the idea has no short AI title. failed: the model call failed. */
  | { ok: false; reason: "not_found" | "no_title" | "failed" };

/** The section's spoken words: transcript segments overlapping its window. */
export function sectionText(segments: Array<{ startSec: number; endSec: number; text: string }>, startSec: number, endSec: number): string {
  return segments
    .filter((s) => s.endSec > startSec && s.startSec < endSec)
    .map((s) => s.text.trim())
    .filter(Boolean)
    .join(" ");
}

export async function loadOrWriteTitleOptions(clipIdeaId: string, opts: { write?: Writer } = {}): Promise<TitleOptionsLoad> {
  const [idea] = await db
    .select({
      title: clipIdeas.onScreenTitle,
      options: clipIdeas.titleOptions,
      hook: clipIdeas.hook,
      startSec: clipIdeas.startSec,
      endSec: clipIdeas.endSec,
      format: clipIdeas.targetFormat,
      sourceId: clipIdeas.sourceProductionItemId,
      brand: productionItems.brand,
    })
    .from(clipIdeas)
    .leftJoin(productionItems, eq(productionItems.id, clipIdeas.sourceProductionItemId))
    .where(eq(clipIdeas.id, clipIdeaId))
    .limit(1);
  if (!idea) return { ok: false, reason: "not_found" };
  if (!idea.title?.trim()) return { ok: false, reason: "no_title" };
  if (idea.options && idea.options.length > 0) return { ok: true, titles: idea.options, written: false };

  const [t] = await db
    .select({ segments: transcripts.segments })
    .from(transcripts)
    .where(eq(transcripts.productionItemId, idea.sourceId))
    .limit(1);
  const pairs =
    idea.format && idea.brand
      ? await loadHookRewrites({ brand: idea.brand, formatName: idea.format }).catch(() => [])
      : [];
  const write = opts.write ?? writeTitleOptions;
  const res: TitleOptionsResult = await write({
    sectionText: sectionText(t?.segments ?? [], Number(idea.startSec), Number(idea.endSec)),
    currentTitle: idea.title,
    hook: idea.hook,
    pairs,
  });
  if (!res.ok) {
    console.error(`[title-options] ${clipIdeaId} ${res.failure.reason}${"message" in res.failure ? ` ${res.failure.message}` : ""}`);
    return { ok: false, reason: "failed" };
  }
  await db.update(clipIdeas).set({ titleOptions: res.titles }).where(eq(clipIdeas.id, clipIdeaId));
  return { ok: true, titles: res.titles, written: true };
}
