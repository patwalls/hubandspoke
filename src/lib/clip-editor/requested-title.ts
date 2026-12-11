/**
 * Put a title someone asked for in a comment onto the clip (titles-learn M2).
 *
 * On the busiest retitling format the brand reviewer asked for a new title
 * in the comments on most clips ("Could we update the title to this: …"),
 * and the editor then opened the clip, found the title layer, retyped it and
 * re-exported. "Use this title" on the comment does the retyping: the new
 * words go where the clip's title is on screen now.
 *
 * Where the title is (the shapes in production, 2026-12):
 * - the hook layer is visible → it is the title;
 * - the hook is hidden and the editor's own text is on screen → that text,
 *   often the same words on two layers (one per scene) — all of them change.
 * Two different visible texts (a title and a CTA, say) can't be told apart,
 * and a clip with nothing on screen has no title to change: null, and the
 * editor changes it by hand. Pure; the caller saves the doc.
 */
import type { ClipEditDoc, TextLayer } from "./doc";
import { hookKey } from "./hook-rewrites";
import { fitTextSizePct } from "./layout";

/** Longest title we will put on screen; a longer "title" is a paragraph the
 *  reader mistook for one. */
export const MAX_REQUESTED_TITLE_CHARS = 120;

/** The title as the comment wrote it, tidied: one line, outer quotes off.
 *  Null when nothing usable is left. */
export function cleanRequestedTitle(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let t = raw.replace(/\s+/g, " ").trim();
  // Comments quote the title: "…", “…”. Strip the outer pair, unless the
  // inside quotes too (`"A" or "B"` is two titles, not one quoted).
  const m = t.match(/^["“”](.*)["“”]$/);
  if (m && !/["“”]/.test(m[1])) t = m[1].trim();
  if (!t || t.length > MAX_REQUESTED_TITLE_CHARS) return null;
  return t;
}

/** The text layers that show the clip's title now, or null when that isn't
 *  one clear thing. */
export function titleLayers(doc: ClipEditDoc): TextLayer[] | null {
  const shown = doc.layers.filter((l): l is TextLayer => l.type === "text" && l.visible && l.text.trim() !== "");
  const hook = shown.filter((l) => l.role === "hook");
  if (hook.length > 0) return hook;
  const own = shown.filter((l) => l.role === "generic");
  if (own.length === 0) return null;
  const keys = new Set(own.map((l) => hookKey(l.text)));
  return keys.size === 1 ? own : null;
}

/** The doc with `title` on screen where its title is, or null when there is
 *  no single title to replace. Each changed layer keeps its look; its size
 *  only shrinks if the new words wouldn't fit its box. */
export function applyRequestedTitle(doc: ClipEditDoc, title: string): ClipEditDoc | null {
  const text = cleanRequestedTitle(title);
  if (!text) return null;
  const targets = titleLayers(doc);
  if (!targets) return null;
  const ids = new Set(targets.map((l) => l.id));
  return {
    ...doc,
    layers: doc.layers.map((l) => {
      if (l.type !== "text" || !ids.has(l.id)) return l;
      const sizePct = Math.min(
        l.style.sizePct,
        fitTextSizePct({ text, style: l.style, canvas: doc.canvas, widthPct: l.widthPct, maxHeightPct: 24 }),
      );
      return { ...l, text, style: { ...l.style, sizePct } };
    }),
  };
}
