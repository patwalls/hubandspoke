/**
 * Text layout for design elements — explicit lines in canvas px, computed
 * once and drawn identically by the stage (DOM) and the exporter (satori).
 * Reuses the clip editor's word-based engine and font metrics.
 */
import { layoutTextBlock, type LaidOutWord } from "@/lib/clip-editor/layout";
import { LINE_HEIGHT_EM } from "@/lib/clip-editor/layout";
import type { FontId } from "@/lib/clip-editor/doc";
import type { DesignCrop, DesignSpan, DesignTextElement } from "./doc";

/** The heavier weight of the same family a bold span draws in — the element
 *  font itself when the family ships nothing bolder (Anton, Bangers, …;
 *  the inline editor's Bold button is disabled for those). */
const BOLDER: Partial<Record<FontId, FontId>> = {
  "inter-regular": "inter-bold",
  "inter-semibold": "inter-bold",
  "montserrat-medium": "montserrat-bold",
  "montserrat-semibold": "montserrat-bold",
  "montserrat-bold": "montserrat-extrabold",
  "poppins-semibold": "poppins-extrabold",
  "lexend-deca-regular": "lexend-deca-bold",
  "lexend-deca-medium": "lexend-deca-bold",
};
export function boldFontId(fontId: FontId): FontId {
  return BOLDER[fontId] ?? fontId;
}

export interface DesignLine {
  /** Each word with its colour and weight (from its span) — drawn as one
   *  run each. `fontId` is set only on a bold word (the bolder font).
   *  `glue` = no space before it: the rest of a word whose colour changes
   *  mid-word (a headline's orange full stop, "trust" + "."). */
  words: Array<{ text: string; color: string | null; fontId?: FontId; glue?: true }>;
  /** Left edge of the line in canvas px, after alignment. */
  x: number;
  /** Top of the line box in canvas px. */
  y: number;
  widthPx: number;
}

export interface DesignTextLayout {
  fontSizePx: number;
  linePitchPx: number;
  lines: DesignLine[];
  /** Total height of all lines. */
  blockHeightPx: number;
  overflows: boolean;
}

/** Break spans into layout words, each remembering its span's colour and
 *  hard breaks (`\n`). */
/** A word that starts a new paragraph remembers how many blank lines
 *  preceded it — they become a paragraph gap in the layout. */
type ParaWord = LaidOutWord & { color: string | null; blankBefore?: number; glue?: true };

function spanWords(spans: DesignSpan[], uppercase: boolean, baseFont: FontId): ParaWord[] {
  const bold = boldFontId(baseFont);
  const out: ParaWord[] = [];
  let blank = 0;
  // A span that ENDS with "\n" (a highlighted phrase starting the next line
  // is its own span) is a hard break into the next span — not a blank line.
  // Counting it as one gave headlines a paragraph gap at every coloured
  // line start (2026-10-14).
  let pendingBreak = false;
  spans.forEach((span, si) => {
    // A span that starts right where the previous one ended (no whitespace
    // on either side) continues that word in another colour.
    const prevText = si > 0 ? spans[si - 1].text : "";
    const continues = si > 0 && prevText.length > 0 && !/\s$/.test(prevText) && /^\S/.test(span.text) && out.length > 0;
    const segments = span.text.split(/\r?\n/);
    segments.forEach((line, li) => {
      const tokens = line.split(/\s+/).filter(Boolean);
      if (tokens.length === 0) {
        if (li > 0 && li < segments.length - 1) blank += 1;
        else if (li > 0) pendingBreak = true;
        return;
      }
      tokens.forEach((t, wi) => {
        const first = wi === 0 && out.length > 0 && (li > 0 || blank > 0 || pendingBreak);
        out.push({
          text: uppercase ? t.toUpperCase() : t,
          ref: si,
          color: span.color ?? null,
          ...(span.bold && bold !== baseFont ? { fontId: bold } : {}),
          ...(first ? { hardBreakBefore: true } : {}),
          ...(first && blank > 0 ? { blankBefore: blank } : {}),
          ...(continues && li === 0 && wi === 0 ? { glue: true as const } : {}),
        });
        if (wi === 0) {
          blank = 0;
          pendingBreak = false;
        }
      });
    });
  });
  return out;
}

/** Vertical room a blank line takes, as a share of the line pitch. */
const PARAGRAPH_GAP = 0.65;

function layoutAt(el: DesignTextElement, fontSizePx: number): DesignTextLayout {
  const parts = spanWords(el.spans, el.style.uppercase, el.style.fontId);
  // The line breaker sees a glued word as part of the word before it (one
  // width, never split); its parts are drawn as separate runs below.
  const groups: ParaWord[][] = [];
  for (const p of parts) {
    if (p.glue && groups.length > 0) groups[groups.length - 1].push(p);
    else groups.push([p]);
  }
  const words: ParaWord[] = groups.map((g) => (g.length === 1 ? g[0] : { ...g[0], text: g.map((p) => p.text).join("") }));
  // The shared engine works in canvas-% units; feed it a canvas whose height
  // makes `sizePct` equal our px, and whose width equals the box width.
  const canvas = { width: el.w, height: 100 };
  const base = layoutTextBlock({
    words: words.map((w) => ({ text: w.text, ref: w.ref, hardBreakBefore: w.hardBreakBefore, fontId: w.fontId })),
    style: {
      fontId: el.style.fontId,
      sizePct: fontSizePx, // height is 100 → sizePct == px
      color: el.style.color,
      outlinePct: 0,
      outlineColor: "#000000",
      uppercase: false, // already applied
      align: "center", // the design engine aligns lines itself below
      lineHeight: LINE_HEIGHT_EM, // rescaled to the element's below
      letterSpacing: 0, // letterSpacingEm below wins
      shadow: null,
      box: null,
    },
    canvas,
    xPct: 50,
    yPct: 0,
    anchor: "top",
    widthPct: 100,
    balance: false,
    letterSpacingEm: el.style.letterSpacing,
  });
  // The engine's pitch is fixed (LINE_HEIGHT_EM); rescale to the element's.
  // Paragraph gaps (blank lines in the text) add to the block on top.
  const pitch = fontSizePx * el.style.lineHeight;
  const gapPx = pitch * PARAGRAPH_GAP;
  const lineGaps: number[] = [];
  {
    let wi = 0;
    for (const line of base.lines) {
      lineGaps.push((words[wi]?.blankBefore ?? 0) * gapPx);
      wi += line.words.length;
    }
  }
  const blockHeightPx = base.lines.length * pitch + lineGaps.reduce((a, b) => a + b, 0);
  const startY =
    el.style.valign === "top"
      ? el.y
      : el.style.valign === "bottom"
        ? el.y + el.h - blockHeightPx
        : el.y + (el.h - blockHeightPx) / 2;

  let wi = 0;
  let offset = 0;
  const lines: DesignLine[] = base.lines.map((line, li) => {
    offset += lineGaps[li];
    const lineWords = line.words.flatMap((w) => {
      const group = groups[wi] ?? [];
      wi += 1;
      if (group.length <= 1) {
        const fontId = group[0]?.fontId;
        return [{ text: w.text, color: group[0]?.color ?? null, ...(fontId ? { fontId } : {}) }];
      }
      return group.map((p, pi) => ({ text: p.text, color: p.color, ...(p.fontId ? { fontId: p.fontId } : {}), ...(pi > 0 ? { glue: true as const } : {}) }));
    });
    const x =
      el.style.align === "left"
        ? el.x
        : el.style.align === "right"
          ? el.x + el.w - line.widthPx
          : el.x + (el.w - line.widthPx) / 2;
    return { words: lineWords, x, y: startY + li * pitch + offset, widthPx: line.widthPx };
  });
  void LINE_HEIGHT_EM;
  return {
    fontSizePx,
    linePitchPx: pitch,
    lines,
    blockHeightPx,
    overflows: blockHeightPx > el.h + 0.5 || lines.some((l) => l.widthPx > el.w + 0.5),
  };
}

/** Lay out a text element; with `autoFit`, shrink until it fits its box. */
export function layoutDesignText(el: DesignTextElement): DesignTextLayout {
  let size = el.style.sizePx;
  let layout = layoutAt(el, size);
  if (!el.style.autoFit) return layout;
  while (layout.overflows && size > el.style.minSizePx) {
    size = Math.max(el.style.minSizePx, size - Math.max(1, size * 0.04));
    layout = layoutAt(el, size);
  }
  return layout;
}

/**
 * How the inline text editor (a textarea in the element's box) sits so typing
 * looks like the finished text: the auto-fit size and line pitch of `text`
 * laid out in this box, and the top padding that puts the block where the
 * valign puts it. Without it the textarea was always top-aligned at the base
 * size, so a bottom-aligned hook jumped up and grew while you typed (Pat,
 * 2026-10-27).
 */
export function textEditorMetrics(
  el: DesignTextElement,
  text: string | DesignSpan[],
): { fontSizePx: number; lineHeightPx: number; paddingTopPx: number } {
  const layout = layoutDesignText({ ...el, spans: typeof text === "string" ? [{ text }] : text });
  const pitch = layout.linePitchPx;
  // No words (an emptied box): the caret line sits where one line would.
  const top = layout.lines.length
    ? layout.lines[0].y - el.y
    : el.style.valign === "top"
      ? 0
      : el.style.valign === "bottom"
        ? el.h - pitch
        : (el.h - pitch) / 2;
  return { fontSizePx: layout.fontSizePx, lineHeightPx: pitch, paddingTopPx: Math.max(0, top) };
}

/**
 * Where a `cover`-fitted picture (or video) is drawn inside its box, in box
 * px: scaled so it covers the box times `crop.zoom`, then panned so the focal
 * point sits at the box centre — clamped so the box never shows a gap. The
 * stage's <img>/<video>, satori's <img> and ffmpeg's scale+crop all take
 * their numbers from here.
 */
export function coverGeometry(
  natural: { width: number; height: number },
  box: { w: number; h: number },
  crop: DesignCrop,
  fit: "cover" | "contain" = "cover",
): { left: number; top: number; width: number; height: number } {
  if (natural.width <= 0 || natural.height <= 0) return { left: 0, top: 0, width: box.w, height: box.h };
  const base = fit === "cover" ? Math.max(box.w / natural.width, box.h / natural.height) : Math.min(box.w / natural.width, box.h / natural.height);
  const scale = base * (fit === "cover" ? crop.zoom : 1);
  const width = natural.width * scale;
  const height = natural.height * scale;
  if (fit === "contain") return { left: (box.w - width) / 2, top: (box.h - height) / 2, width, height };
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  const left = clamp(box.w / 2 - crop.x * width, Math.min(0, box.w - width), 0);
  const top = clamp(box.h / 2 - crop.y * height, Math.min(0, box.h - height), 0);
  return { left, top, width, height };
}

/** At soften 100: blur radius (canvas px) and contrast. Deliberately mild —
 *  shapes stay readable, only fine detail and punch go (Canva's Sharpness
 *  and Clarity at -100), so the person in front pops without a halo. */
const SOFTEN_MAX_BLUR_PX = 4;
const SOFTEN_MIN_CONTRAST = 0.85;

/** The CSS filter for a picture's `soften` (0–100) and where the picture
 *  sits: `g` grown by twice the blur radius on every side, so the blur's
 *  see-through fringe falls outside the clipping box instead of fading the
 *  picture's edges. Stage and exporter both use it. */
export function softenLook(
  g: { left: number; top: number; width: number; height: number },
  soften: number | undefined,
): { geometry: { left: number; top: number; width: number; height: number }; filter: string | undefined } {
  if (!soften) return { geometry: g, filter: undefined };
  const t = Math.min(100, soften) / 100;
  const blurPx = Math.round(t * SOFTEN_MAX_BLUR_PX * 10) / 10;
  const contrast = Math.round((1 - t * (1 - SOFTEN_MIN_CONTRAST)) * 100) / 100;
  const b = blurPx * 2;
  return {
    geometry: { left: g.left - b, top: g.top - b, width: g.width + 2 * b, height: g.height + 2 * b },
    filter: `blur(${blurPx}px) contrast(${contrast})`,
  };
}

/** Inverse of `coverGeometry`'s pan: the crop that puts the picture at
 *  (left, top) — how dragging inside a picture becomes a focal point. */
export function cropForOffset(
  natural: { width: number; height: number },
  box: { w: number; h: number },
  crop: DesignCrop,
  offset: { left: number; top: number },
): DesignCrop {
  const g = coverGeometry(natural, box, crop);
  const x = g.width > 0 ? (box.w / 2 - offset.left) / g.width : 0.5;
  const y = g.height > 0 ? (box.h / 2 - offset.top) / g.height : 0.5;
  const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
  return { ...crop, x: clamp01(x), y: clamp01(y) };
}
