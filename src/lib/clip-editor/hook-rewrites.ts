/**
 * How editors rewrite a format's AI hooks (project "hooks learn", M1).
 *
 * Every clip edit starts with the clip idea's AI hook on screen. On the
 * busiest clip format about half the clips ship with other words: the editor
 * cuts the hook down, or hides it and types their own short line (often a
 * line the guest says in the clip). The clip-idea hook writer gets this
 * format's recent (AI hook → shipped line) pairs so it writes the way the
 * editors ship, not the way they have to fix.
 *
 * Pure: the loader is `services/clip-editor/hook-rewrites.ts`. The words a
 * clip ships with = its visible hook layer, or (hook hidden) the visible
 * text the editor added. A change that only trims emoji, spaces, case or
 * end punctuation is not a rewrite.
 */
import type { ClipEditDoc, TextLayer } from "./doc";
import { fitTextSizePct } from "./layout";

export interface HookRewrite {
  ai: string;
  shipped: string;
  /** "title": `ai` is the idea's short on-screen title (hook-v6+), not the
   *  long narrator hook — the writer sees how its OWN title was changed. */
  kind?: "title";
}

/** One edited clip as the learners read it: the idea's AI hook, its AI
 *  on-screen title when it had one (titles-learn M1), the edited doc. */
export interface HookRow {
  aiHook: string | null;
  aiTitle?: string | null;
  doc: ClipEditDoc;
}

/** At most this many pairs go into one prompt. */
export const MAX_REWRITES = 8;

/** Folds away what an editor tidies without rewriting: emoji, case,
 *  whitespace and punctuation. Structural, not meaning. */
export function hookKey(s: string): string {
  return s
    .toLowerCase()
    .replace(/[\p{Extended_Pictographic}\p{Emoji_Presentation}️‍]/gu, "")
    .replace(/[\p{P}\p{S}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/** The words this clip shipped with on screen, or null when it shows none. */
export function shippedHookLine(doc: ClipEditDoc): string | null {
  const texts = doc.layers.filter((l): l is TextLayer => l.type === "text" && l.visible && l.text.trim() !== "");
  const hook = texts.find((l) => l.role === "hook");
  if (hook) return oneLine(hook.text);
  // Hook hidden: the editor's own lines, top to bottom, each once.
  const own = [...new Set(texts.filter((l) => l.role === "generic").sort((a, b) => a.yPct - b.yPct).map((l) => oneLine(l.text)))];
  return own.length ? own.join(" / ") : null;
}

/** The pair this clip makes, or null when the editor kept the AI's words.
 *  When the idea came with a short on-screen title (titles-learn M1) the
 *  clip started with THAT on screen, so the shipped words are compared with
 *  the title: kept title = no pair, changed title = an (AI title → shipped)
 *  pair. Before M1 every such clip read as "rewritten" against the long
 *  hook, so the writer never saw which of its titles editors kept. */
export function hookRewrite(aiHook: string | null, doc: ClipEditDoc, aiTitle?: string | null): HookRewrite | null {
  if (!aiHook || !aiHook.trim()) return null;
  const shipped = shippedHookLine(doc);
  if (!shipped) return null;
  const title = aiTitle?.trim() ? oneLine(aiTitle) : null;
  if (title) {
    if (hookKey(shipped) === hookKey(title)) return null;
    return { ai: title, shipped, kind: "title" };
  }
  if (hookKey(shipped) === hookKey(aiHook)) return null;
  return { ai: oneLine(aiHook), shipped };
}

/** Pairs from clips newest first: one per distinct shipped line, capped. */
export function collectHookRewrites(rows: HookRow[], max = MAX_REWRITES): HookRewrite[] {
  const out: HookRewrite[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    const p = hookRewrite(r.aiHook, r.doc, r.aiTitle);
    if (!p || seen.has(hookKey(p.shipped))) continue;
    seen.add(hookKey(p.shipped));
    out.push(p);
    if (out.length >= max) break;
  }
  return out;
}

/** Longest on-screen title kept; editors' own lines run 20–50 characters. */
export const MAX_TITLE_CHARS = 60;

/** The writer's on-screen title, cleaned, or null when missing / too long. */
export function cleanOnScreenTitle(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const t = raw.replace(/\s+/g, " ").trim().replace(/^["“']+|["”']+$/g, "").trim();
  if (!t || t.length > MAX_TITLE_CHARS) return null;
  return t;
}

/** How many other titles the clip editor offers (titles-learn M3). */
export const TITLE_OPTIONS = 3;

/** The writer's other titles, tidied: each a clean on-screen title, none a
 *  repeat of the main title or of each other, at most `TITLE_OPTIONS`.
 *  Null when none survive. */
export function cleanTitleOptions(raw: unknown, mainTitle: string | null): string[] | null {
  if (!Array.isArray(raw)) return null;
  const seen = new Set(mainTitle ? [hookKey(mainTitle)] : []);
  const out: string[] = [];
  for (const r of raw) {
    const t = cleanOnScreenTitle(r);
    if (!t || seen.has(hookKey(t))) continue;
    seen.add(hookKey(t));
    out.push(t);
    if (out.length === TITLE_OPTIONS) break;
  }
  return out.length ? out : null;
}

/** The writer's ask when this format's editors retitle (hooks-learn M3).
 *  With "AI title → shipped" pairs above (titles-learn M1) it also says to
 *  write like the titles that shipped, not like the AI's own titles. */
export function onScreenTitleBlock(pairs: HookRewrite[] = []): string {
  const learned = pairs.some((p) => p.kind === "title");
  return [
    `ON-SCREEN TITLE — this format's editors hide the long hook and put a short title on screen instead (see the pairs above). Also return \`onScreenTitle\`: 3–8 words, under ${MAX_TITLE_CHARS} characters, the topic of THIS section the way those editors title it (e.g. "Why cold email still works"). No emoji, no trailing colon. The \`hook\` stays the full narrator line.`,
    `Also return \`otherTitles\`: ${TITLE_OPTIONS} more titles for the same section, same rules, each a different angle (the number or result, the problem, the payoff, a surprising detail) — the editor picks one if your first doesn't fit. Never the same title reworded.`,
    ...(learned
      ? [
          `The "AI title" pairs above are titles YOU wrote that the team changed before posting. Write the title the way the shipped ones read, not the way the AI ones did: copy their capitalization, their length, and the kind of title they are — if they lead with a concrete number or dollar figure from the section, name the stakes, or end with a payoff, do that with THIS section's own facts. Never invent a number the section doesn't say.`,
        ]
      : []),
  ].join("\n");
}

/** The hook writer's system-prompt block, or null with no pairs. */
export function hookRewritesBlock(pairs: HookRewrite[]): string | null {
  if (pairs.length === 0) return null;
  const lines = pairs
    .slice(0, MAX_REWRITES)
    .map((p) => (p.kind === "title" ? `- AI title: "${p.ai}"\n  Shipped title: "${p.shipped}"` : `- AI wrote: "${p.ai}"\n  Editor shipped: "${p.shipped}"`));
  return [
    `HOW EDITORS REWRITE THIS FORMAT'S HOOKS — recent clips where the editor replaced the AI's on-screen hook before posting (newest first):`,
    ``,
    ...lines,
    ``,
    `Write your hook the way they ship it: match their length, voice and kind of line (if they swap a long sentence for a short line the speaker says, do that). Never copy their facts or words into a different clip — each clip's hook comes from its own section. The REFERENCE LIBRARY rule still applies.`,
  ].join("\n");
}

/** The format page's view of it (hooks-learn M2): how many of the format's
 *  edited clips shipped their own words instead of the AI hook, and the
 *  pairs new clip ideas learn from. Same pairs the hook writer sees. */
export interface HookRewriteSummary {
  /** Edited clips that started from an AI hook and show words on screen. */
  clips: number;
  /** Of those, how many shipped other words. */
  rewritten: number;
  /** One per distinct shipped line, newest first, capped. */
  pairs: HookRewrite[];
  /** Of `clips`, how many hid the AI hook and showed the editor's own line
   *  instead (hooks-learn M3). */
  retitled: number;
  /** Editors retitle most clips → new clip ideas also get a short on-screen
   *  title and the clip editor starts with it. See `startsWithTitle`. */
  startsWithTitle: boolean;
  /** Of `clips`, how many started with the idea's short AI title
   *  (titles-learn M1) — then `rewritten` counts changed titles, and the
   *  format page says "title" instead of "hook". */
  titled: number;
}

/** Below this many clips a share ("1 of 2") says nothing. */
export const MIN_SUMMARY_CLIPS = 3;

/** The editor hid the AI hook and put their own line on screen instead —
 *  a new title, not a trim of the AI's sentence. */
export function isRetitle(doc: ClipEditDoc): boolean {
  const texts = doc.layers.filter((l): l is TextLayer => l.type === "text");
  const hook = texts.find((l) => l.role === "hook");
  if (!hook || hook.visible) return false;
  return texts.some((l) => l.role === "generic" && l.visible && l.text.trim() !== "");
}

/** At least this share of a format's edited clips retitled → new ideas get a
 *  short on-screen title (hooks-learn M3). Editors on one brand hid the hook
 *  on 4 of 4 hook-v3+ clips; on a brand that keeps the AI hook it was 0 of 5. */
export const RETITLE_SHARE = 0.5;

/** Should new clip ideas of this format carry a short on-screen title? Needs
 *  enough clips to mean something, and most of them retitled. */
export function startsWithTitle(rows: HookRow[]): boolean {
  const counted = rows.filter((r) => r.aiHook?.trim() && shippedHookLine(r.doc) !== null);
  if (counted.length < MIN_SUMMARY_CLIPS) return false;
  return counted.filter((r) => isRetitle(r.doc)).length / counted.length >= RETITLE_SHARE;
}

/** The text a new clip edit's hook layer starts with: the idea's short
 *  on-screen title when it has one, else the AI hook. */
export function startingHookText(idea: { hook: string; onScreenTitle?: string | null }): string {
  const title = idea.onScreenTitle?.replace(/\s+/g, " ").trim();
  return title ? title : idea.hook;
}

/**
 * Put a retitling format's short title where its editors put titles
 * (hooks-learn M4). A format's look can carry its own title slot — one
 * visible whole-clip text layer beside the hook. Editors on such a format
 * hid the hook AND that slot on every clip, then rebuilt the slot by hand
 * (same font, size, box, position) with their title, on the main section.
 * So: the title goes in the slot (refitted, on the body when the clip opens
 * with an intro) and the hook layer starts hidden. No title, no slot or
 * more than one candidate (a look with a fixed CTA and a title can't be
 * told apart) → the doc is unchanged.
 */
export function startInTitleSlot(doc: ClipEditDoc, title: string | null | undefined): ClipEditDoc {
  const text = title?.replace(/\s+/g, " ").trim();
  if (!text) return doc;
  const slots = doc.layers.filter(
    (l): l is TextLayer => l.type === "text" && l.role === "generic" && l.visible && l.sectionId === null,
  );
  if (slots.length !== 1) return doc;
  const slot = slots[0];
  const hasIntro = doc.sections.some((s) => s.role === "intro");
  const body = doc.sections.find((s) => s.role === "body");
  const sizePct = Math.min(
    slot.style.sizePct,
    fitTextSizePct({ text, style: slot.style, canvas: doc.canvas, widthPct: slot.widthPct, maxHeightPct: 24 }),
  );
  return {
    ...doc,
    layers: doc.layers.map((l) => {
      if (l === slot) {
        return { ...slot, text, sectionId: hasIntro && body ? body.id : null, style: { ...slot.style, sizePct } };
      }
      if (l.type === "text" && l.role === "hook") return { ...l, visible: false };
      return l;
    }),
  };
}

/** Null when there are too few clips or editors kept every AI hook. */
export function summarizeHookRewrites(rows: HookRow[]): HookRewriteSummary | null {
  const counted = rows.filter((r) => r.aiHook?.trim() && shippedHookLine(r.doc) !== null);
  if (counted.length < MIN_SUMMARY_CLIPS) return null;
  const rewritten = counted.filter((r) => hookRewrite(r.aiHook, r.doc, r.aiTitle) !== null).length;
  if (rewritten === 0) return null;
  const retitled = counted.filter((r) => isRetitle(r.doc)).length;
  const titled = counted.filter((r) => r.aiTitle?.trim()).length;
  return { clips: counted.length, rewritten, pairs: collectHookRewrites(counted), retitled, startsWithTitle: startsWithTitle(counted), titled };
}
