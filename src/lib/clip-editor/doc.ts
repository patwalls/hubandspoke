/**
 * The clip edit document — the single source of truth for an in-app clip edit.
 *
 * Architecture (read this before extending the editor):
 *
 *   ClipEditDoc ──compileRenderPlan()──▶ RenderPlan ──▶ browser preview
 *   (editing intent,                    (flat, resolved,   └▶ ffmpeg renderer
 *    persisted as JSON)                  renderer-facing)    └▶ (future) any other renderer
 *
 * The DOC records what the editor *meant*: "this section of the source, minus
 * these removed ranges (and why each was removed), with these overlay layers".
 * It never stores anything derivable — no output timestamps, no caption cues,
 * no pixel positions. That is what makes it safe to evolve: a new renderer, a
 * new caption chunker, or a new canvas size re-derives everything from the
 * same saved doc.
 *
 * The PLAN (plan.ts) is the only thing renderers read. The preview player and
 * the ffmpeg exporter both consume the same plan, which is what keeps "what I
 * see" and "what I export" the same cut. Never teach a renderer to read the
 * doc directly.
 *
 * Coordinates are percentages of the canvas (0–100), sizes are percentages of
 * canvas height, times are seconds on the SOURCE timeline. Nothing in the doc
 * is in pixels or output-time, so the same doc renders at any resolution.
 *
 * Versioning: bump CLIP_EDIT_DOC_VERSION and add a step to `migrateDoc` when
 * the shape changes. Saved docs and render snapshots are migrated on read.
 */
import { z } from "zod";
import { imageSourceSchema } from "@/lib/editor/image-source";
import { fitTextSizePct } from "./layout";

export const CLIP_EDIT_DOC_VERSION = 1;

// ─── Primitives ─────────────────────────────────────────────────────────────

const sec = z.number().finite().min(0);
const pct = z.number().finite().min(0).max(100);
const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/);

export const timeRangeSchema = z
  .object({ startSec: sec, endSec: sec })
  .refine((r) => r.endSec > r.startSec, "endSec must be after startSec");
export type TimeRange = z.infer<typeof timeRangeSchema>;

/** Why a range was removed. Kept so bulk actions are reversible as a group
 *  ("restore all filler words") and so we can learn from manual edits later. */
/** "trim" = a sliver shaved off the start or end of one word to clean a
 *  blip at the join (the transcript keeps showing the word). */
export const REMOVAL_REASONS = ["manual", "filler", "silence", "trim"] as const;
export type RemovalReason = (typeof REMOVAL_REASONS)[number];

const removalSchema = z
  .object({
    startSec: sec,
    endSec: sec,
    reason: z.enum(REMOVAL_REASONS),
  })
  .refine((r) => r.endSec > r.startSec, "endSec must be after startSec");
export type Removal = z.infer<typeof removalSchema>;

/** How far the video can be zoomed (scalePct). */
export const MAX_VIDEO_SCALE_PCT = 400;

const videoPlacementSchema = z.object({
  /** contain = whole frame visible, letterboxed (never crops a two-shot).
   *  cover = fill the canvas, cropping the overflow. */
  fit: z.enum(["contain", "cover"]),
  /** Vertical center of the video, % of canvas height (contain only). */
  yPct: pct,
  /** Horizontal pan across the cropped overflow, 0 = left … 100 = right
   *  (cover only). */
  panXPct: pct,
  /** Size relative to "fit", 100 = touches the canvas edges. Below 100
   *  insets the video so the background shows around it (contain only);
   *  above 100 ZOOMS — the video overflows the canvas and is cropped, panned
   *  with panXPct / yPct (contain) or panXPct / panYPct (cover). Defaulted so
   *  docs saved before this field existed still parse. */
  scalePct: z.number().finite().min(30).max(MAX_VIDEO_SCALE_PCT).default(100),
  /** Vertical pan across the cropped overflow, 0 = top … 100 = bottom
   *  (cover only; contain pans with yPct). */
  panYPct: pct.default(50),
  /** Corner radius as % of the video's shorter side; 50 = fully round ends
   *  (contain only). */
  radiusPct: z.number().finite().min(0).max(50).default(0),
});
export type VideoPlacement = z.infer<typeof videoPlacementSchema>;

/**
 * A contiguous window of the source, minus the ranges removed inside it.
 * Sections play in array order, so reordering footage (e.g. pulling the
 * intro to the top) is just reordering sections.
 */
const sectionSchema = z
  .object({
    id: z.string().min(1),
    /** Informational — drives labels and the "include intro" toggle. */
    role: z.enum(["intro", "body"]),
    startSec: sec,
    endSec: sec,
    /** Sorted, non-overlapping, clamped to the window. See removals.ts. */
    removals: z.array(removalSchema),
    /** This scene's own framing (zoom / position / fit). Absent = the doc's
     *  `video`, like every other scene. */
    video: videoPlacementSchema.optional(),
    /** Footage from an uploaded clip (`doc.media`) instead of the source
     *  video. Times are then on THAT file's timeline, and the scene has no
     *  transcript words — see `isSourceSection`. Absent = the source. */
    mediaId: z.string().min(1).optional(),
  })
  .refine((s) => s.endSec > s.startSec, "endSec must be after startSec");
export type Section = z.infer<typeof sectionSchema>;

/**
 * A video file uploaded into this edit (an intro recorded separately, say) —
 * not part of the source recording. Always in the app's own bucket; only the
 * key is stored. Size and duration are read in the browser at upload time.
 */
const mediaSchema = z.object({
  id: z.string().min(1),
  key: z.string().min(1).max(1024),
  name: z.string().max(200),
  durationSec: z.number().finite().positive(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  /** Whisper's words for this file, on ITS timeline (0 = the file's first
   *  frame). Absent until transcribed, or when the file has no speech. */
  words: z
    .array(z.object({ text: z.string().max(100), startSec: z.number().finite().min(0), endSec: z.number().finite().min(0) }))
    .max(5000)
    .optional(),
});
export type MediaAsset = z.infer<typeof mediaSchema>;

/** True for a scene cut from the source recording (the one with a
 *  transcript); false for an uploaded clip. Everything word-based —
 *  transcript, captions, fillers, silences — only looks at these. */
export function isSourceSection(s: Section): boolean {
  return !s.mediaId;
}

// ─── Canvas + video placement ───────────────────────────────────────────────

const canvasSchema = z.object({
  width: z.number().int().min(16).max(4096),
  height: z.number().int().min(16).max(4096),
  fps: z.number().int().min(1).max(60),
  background: hexColor,
});
export type Canvas = z.infer<typeof canvasSchema>;


// ─── Overlay layers ─────────────────────────────────────────────────────────

export const FONT_IDS = [
  "montserrat-extrabold",
  "montserrat-bold",
  "poppins-extrabold",
  "poppins-semibold",
  "archivo-black",
  "anton",
  "bebas-neue",
  "bangers",
  "dm-serif-display",
  "permanent-marker",
  "montserrat-semibold",
  "montserrat-medium",
  "inter-bold",
  "inter-semibold",
  "inter-regular",
  "lexend-deca-regular",
  "lexend-deca-medium",
  "lexend-deca-bold",
] as const;
export type FontId = (typeof FONT_IDS)[number];

const textStyleSchema = z.object({
  fontId: z.enum(FONT_IDS),
  /** Font size as % of canvas height — resolution independent. */
  sizePct: z.number().finite().min(0.5).max(20),
  color: hexColor,
  /** Outline thickness as % of font size. 0 = none. */
  outlinePct: z.number().finite().min(0).max(30),
  outlineColor: hexColor,
  uppercase: z.boolean(),
  /** How the lines sit inside the layer's wrap box (centred on `xPct`). */
  align: z.enum(["left", "center", "right"]).default("center"),
  /** Line pitch in em (1.18 = the tight social-hook default). */
  lineHeight: z.number().finite().min(0.7).max(3).default(1.18),
  /** Extra space after every glyph, in em (CSS letter-spacing / ASS spacing). */
  letterSpacing: z.number().finite().min(-0.1).max(1).default(0),
  /** Soft drop shadow. Sizes are % of the font size so they scale with it. */
  shadow: z
    .object({ color: hexColor, alpha: z.number().min(0).max(1), blurPct: z.number().min(0).max(40), xPct: z.number().min(-40).max(40), yPct: z.number().min(-40).max(40) })
    .nullable()
    .default(null),
  /** A rounded box behind each line (the TikTok / Notes look) — or, with
   *  mode "block", ONE box behind the whole text (a title card). */
  box: z
    .object({ color: hexColor, alpha: z.number().min(0).max(1), radiusPct: z.number().min(0).max(60), padPct: z.number().min(0).max(60), mode: z.enum(["line", "block"]).optional() })
    .nullable()
    .default(null),
});
export type TextStyle = z.infer<typeof textStyleSchema>;
export type TextShadow = NonNullable<TextStyle["shadow"]>;
export type TextBox = NonNullable<TextStyle["box"]>;

/** Ready-made caption looks. "Clean" is the slick one: no outline, a soft
 *  shadow. Applied on top of the current font/size/colour/alignment. */
export const TEXT_STYLE_PRESETS: Record<"clean" | "outline" | "boxed", { label: string; hint: string; patch: Pick<TextStyle, "outlinePct" | "shadow" | "box"> & { color?: string } }> = {
  clean: { label: "Clean", hint: "No outline, a soft shadow", patch: { outlinePct: 0, shadow: { color: "#000000", alpha: 0.55, blurPct: 14, xPct: 0, yPct: 5 }, box: null } },
  outline: { label: "Outline", hint: "Thick dark outline (the classic)", patch: { outlinePct: 8, shadow: null, box: null } },
  boxed: { label: "Boxed", hint: "Rounded box behind each line", patch: { outlinePct: 0, shadow: null, box: { color: "#000000", alpha: 0.7, radiusPct: 22, padPct: 22 } } },
};
export type TextAlign = TextStyle["align"];

/** What a new text layer starts as: white, outlined, centred. */
export const DEFAULT_TEXT_STYLE: TextStyle = {
  fontId: "montserrat-extrabold",
  sizePct: 4,
  color: "#FFFFFF",
  outlinePct: 8,
  outlineColor: "#000000",
  uppercase: false,
  align: "center",
  lineHeight: 1.18,
  letterSpacing: 0,
  shadow: null,
  box: null,
};

/** Which edge of the layer's box sits on `yPct`. A hook anchored "bottom"
 *  grows UP as it wraps to more lines, so it never collides with the video
 *  below it; captions anchored "top" grow down. */
const anchorSchema = z.enum(["top", "center", "bottom"]);
export type LayerAnchor = z.infer<typeof anchorSchema>;

const layerBase = {
  id: z.string().min(1),
  visible: z.boolean(),
  /** Horizontal center, % of canvas width. */
  xPct: pct,
  yPct: pct,
  anchor: anchorSchema,
};

const textLayerSchema = z.object({
  ...layerBase,
  type: z.literal("text"),
  /** "hook" marks THE hook so the workflow can find it (title, clip idea
   *  sync). Any other text layer is "generic". */
  role: z.enum(["hook", "generic"]),
  text: z.string().max(500),
  /** Wrap width, % of canvas width. */
  widthPct: z.number().finite().min(10).max(100),
  /** Shrink to fit: the box's height, % of canvas height. The text is set
   *  at `style.sizePct` or smaller so the block fits it (scene.ts). null =
   *  off — the block is as tall as its lines. */
  fitHeightPct: z.number().finite().min(2).max(100).nullable().default(null),
  style: textStyleSchema,
  /** Shown only while this section (scene) plays — a title card. null = the
   *  whole clip. A scene that no longer exists shows it nowhere. */
  sectionId: z.string().nullable().default(null),
});
export type TextLayer = z.infer<typeof textLayerSchema>;

const captionsLayerSchema = z.object({
  ...layerBase,
  type: z.literal("captions"),
  style: textStyleSchema,
  /** Words shown at once. Short cues are what make captions feel "fast". */
  maxWordsPerCue: z.number().int().min(1).max(12),
  maxCharsPerCue: z.number().int().min(4).max(120),
  /** Colour the word being spoken. null = no karaoke highlight. */
  highlightColor: hexColor.nullable(),
  /** Show commas/periods on screen. Off by default — the cues still break
   *  on them, which is what makes captions feel like sentences. */
  showPunctuation: z.boolean().default(false),
});
export type CaptionsLayer = z.infer<typeof captionsLayerSchema>;

/** A picture — a logo, a watermark, a sticker — sized by width; its height
 *  follows the picture's own aspect ratio, so neither renderer needs the
 *  dimensions up front (the stage lets the browser size it, ffmpeg scales
 *  `w:-1`). `xPct` is its horizontal centre, `anchor` says which edge
 *  `yPct` is. */
const imageLayerSchema = z.object({
  ...layerBase,
  type: z.literal("image"),
  src: imageSourceSchema,
  /** Width, % of canvas width. */
  widthPct: z.number().finite().min(2).max(100),
  /** 0–1. */
  opacity: z.number().finite().min(0).max(1).default(1),
  /** Shown only while this section (scene) plays. null = the whole clip. */
  sectionId: z.string().nullable().default(null),
});
export type ImageLayer = z.infer<typeof imageLayerSchema>;

/** Discriminated on `type`. To add a layer kind (b-roll, progress bar…):
 *  add a schema here, resolve it in plan.ts, draw it in the stage
 *  component and in the ffmpeg renderer. Array order = z-order, last on top. */
const layerSchema = z.discriminatedUnion("type", [
  textLayerSchema,
  captionsLayerSchema,
  imageLayerSchema,
]);
export type Layer = z.infer<typeof layerSchema>;

// ─── The document ───────────────────────────────────────────────────────────

export const clipEditDocSchema = z.object({
  version: z.literal(CLIP_EDIT_DOC_VERSION),
  canvas: canvasSchema,
  sections: z.array(sectionSchema).min(1).max(20),
  video: videoPlacementSchema,
  layers: z.array(layerSchema).max(50),
  /** Uploaded clips scenes can play from (`section.mediaId`). Defaulted so
   *  docs saved before uploads existed still parse. */
  media: z.array(mediaSchema).max(20).default([]),
  /**
   * Transcript corrections, keyed by the word's start time in ms (stable
   * across re-windowing; array indexes are not). Affects captions only —
   * correcting "Shopfy" → "Shopify" must not change the cut.
   */
  wordEdits: z.record(z.string().regex(/^(?:[\w-]+@)?\d+$/), z.string().max(80)),
  /**
   * The frame picked as the reel's cover (cover.ts): a SOURCE moment inside
   * one section, so trims elsewhere don't move it. Optional so older docs
   * parse; absent = no cover file is made.
   */
  cover: z.object({ sectionId: z.string(), sourceSec: sec }).nullable().optional(),
});
export type ClipEditDoc = z.infer<typeof clipEditDocSchema>;

export type AspectRatio = "9:16" | "16:9" | "1:1";

// ─── The format's look ──────────────────────────────────────────────────────

/**
 * The style half of a document — what a Descript "pack" was: canvas
 * background, how the video sits, and the overlay layers with their fonts
 * and positions. Stored per format (`formats.clip_template`) so every new
 * edit for that format starts from the same look. Never holds cuts.
 */
export const clipLookSchema = z.object({
  version: z.literal(1),
  background: hexColor,
  video: videoPlacementSchema,
  layers: z.array(layerSchema).max(50),
});
export type ClipLook = z.infer<typeof clipLookSchema>;

export function lookFromDoc(doc: ClipEditDoc): ClipLook {
  return { version: 1, background: doc.canvas.background, video: doc.video, layers: doc.layers };
}

/**
 * Apply a look to a document: background, video placement and layers are
 * taken from the look; the hook layer's TEXT stays this clip's (re-fitted
 * to the look's hook box). Everything about the cut is untouched.
 */
export function applyLook(doc: ClipEditDoc, look: ClipLook): ClipEditDoc {
  const currentHook = doc.layers.find((l): l is TextLayer => l.type === "text" && l.role === "hook");
  const layers: Layer[] = look.layers.map((l) => {
    if (l.type === "text" && l.role === "hook" && currentHook) {
      const style = { ...l.style };
      style.sizePct = Math.min(
        style.sizePct,
        fitTextSizePct({ text: currentHook.text, style, canvas: doc.canvas, widthPct: l.widthPct, maxHeightPct: l.anchor === "bottom" ? Math.max(6, l.yPct - 4) : 24 }),
      );
      return { ...l, text: currentHook.text, style };
    }
    return l;
  });
  return { ...doc, canvas: { ...doc.canvas, background: look.background }, video: look.video, layers };
}

/** A fresh generic text layer, placed in the middle of the canvas. */
export function createTextLayer(args: { text: string; canvas: { width: number; height: number } }): TextLayer {
  return {
    id: newLayerId("text"),
    type: "text",
    role: "generic",
    visible: true,
    text: args.text,
    xPct: 50,
    yPct: 50,
    anchor: "center",
    widthPct: 80,
    fitHeightPct: null,
    style: { ...DEFAULT_TEXT_STYLE, sizePct: args.canvas.height > args.canvas.width ? 3.2 : 4.5 },
    sectionId: null,
  };
}

/** Descript's Text / Subtitle / Title elements. */
export type TextElementKind = "text" | "subtitle" | "title";

/**
 * A new text element, for the scene passed in (null = the whole clip) — the
 * same rule as framing: pick a scene on the timeline and what you add
 * belongs to it. A title is a title card: bold text on ONE filled box.
 */
export function createTextElement(args: { kind: TextElementKind; canvas: { width: number; height: number }; sectionId: string | null }): TextLayer {
  const base = createTextLayer({ text: args.kind === "title" ? "Your title" : args.kind === "subtitle" ? "Your subtitle" : "Your text", canvas: args.canvas });
  const vertical = args.canvas.height > args.canvas.width;
  if (args.kind === "text") return { ...base, sectionId: args.sectionId };
  if (args.kind === "subtitle") {
    return {
      ...base,
      sectionId: args.sectionId,
      yPct: 72,
      widthPct: 76,
      style: { ...base.style, fontId: "inter-semibold", sizePct: vertical ? 2.4 : 3.2, outlinePct: 0, shadow: { color: "#000000", alpha: 0.55, blurPct: 14, xPct: 0, yPct: 5 } },
    };
  }
  return {
    ...base,
    sectionId: args.sectionId,
    yPct: 62,
    widthPct: 64,
    style: {
      ...base.style,
      fontId: "montserrat-bold",
      sizePct: vertical ? 2.8 : 4,
      outlinePct: 0,
      lineHeight: 1.12,
      box: { color: "#2F7FB8", alpha: 1, radiusPct: 10, padPct: 34, mode: "block" },
    },
  };
}

/** A fresh image layer — a logo where a watermark goes and where the
 *  default hook and captions are not: the top-right corner above the hook
 *  on a vertical canvas, the right edge between hook and captions on a
 *  landscape one. (Text is drawn over images, so a logo dropped under the
 *  hook could not be grabbed.) */
export function createImageLayer(args: { src: ImageLayer["src"]; canvas: { width: number; height: number } }): ImageLayer {
  const vertical = args.canvas.height > args.canvas.width;
  return {
    id: newLayerId("image"),
    type: "image",
    visible: true,
    src: args.src,
    xPct: vertical ? 80 : 88,
    yPct: vertical ? 4 : 50,
    anchor: vertical ? "top" : "center",
    widthPct: vertical ? 32 : 16,
    opacity: 1,
    sectionId: null,
  };
}

function newLayerId(kind: string): string {
  return `${kind}-${Math.random().toString(36).slice(2, 10)}`;
}

const CANVAS_BY_ASPECT: Record<AspectRatio, { width: number; height: number }> =
  {
    "9:16": { width: 1080, height: 1920 },
    "16:9": { width: 1920, height: 1080 },
    "1:1": { width: 1080, height: 1080 },
  };

/** The preset a canvas matches by ratio, or null for a custom size. */
export function aspectOfCanvas(canvas: { width: number; height: number }): AspectRatio | null {
  for (const [aspect, size] of Object.entries(CANVAS_BY_ASPECT) as [AspectRatio, { width: number; height: number }][]) {
    if (canvas.width * size.height === canvas.height * size.width) return aspect;
  }
  return null;
}

/**
 * Re-aspect a document in place (portrait ⇄ landscape). The cut, video
 * placement and layer positions are canvas percentages, so they carry over
 * as-is. Text sizes (% of canvas height) and image widths (% of canvas
 * width) are rescaled so each keeps its on-screen size instead of halving
 * or doubling with the canvas. Layout is the editor's to tidy afterwards.
 */
export function setDocAspect(doc: ClipEditDoc, aspect: AspectRatio): ClipEditDoc {
  const { width, height } = CANVAS_BY_ASPECT[aspect];
  if (doc.canvas.width === width && doc.canvas.height === height) return doc;
  const hScale = doc.canvas.height / height;
  const wScale = doc.canvas.width / width;
  const scale = (v: number, by: number, min: number, max: number) =>
    Math.min(max, Math.max(min, Math.round(v * by * 100) / 100));
  const layers = doc.layers.map((l): Layer => {
    if (l.type === "image") return { ...l, widthPct: scale(l.widthPct, wScale, 2, 100) };
    const style = { ...l.style, sizePct: scale(l.style.sizePct, hScale, 0.5, 20) };
    if (l.type === "text") {
      return { ...l, style, fitHeightPct: l.fitHeightPct === null ? null : scale(l.fitHeightPct, hScale, 2, 100) };
    }
    return { ...l, style };
  });
  return { ...doc, canvas: { ...doc.canvas, width, height }, layers };
}

/** An uploaded clip's words share times with the source's, so their
 *  corrections are keyed under the clip's id. */
export function wordEditKey(startSec: number, mediaId?: string): string {
  const ms = String(Math.round(startSec * 1000));
  return mediaId ? `${mediaId}@${ms}` : ms;
}

/**
 * The starting document for a clip idea. Layout mirrors the "Reels Layout"
 * the team already ships: black 9:16 canvas, the source video uncropped and
 * vertically centered, hook above it, captions below it. For a landscape
 * canvas the video fills the frame and both text layers sit over it.
 */
export function createDefaultDoc(args: {
  startSec: number;
  endSec: number;
  hook: string;
  aspectRatio?: AspectRatio;
  /** Optional prepended intro ranges (clip_ideas.hook_segments). */
  introRanges?: TimeRange[];
}): ClipEditDoc {
  const aspect = args.aspectRatio ?? "9:16";
  const vertical = aspect !== "16:9";
  const sections: Section[] = [
    ...(args.introRanges ?? []).map((r, i) => ({
      id: `intro-${i + 1}`,
      role: "intro" as const,
      startSec: r.startSec,
      endSec: r.endSec,
      removals: [],
    })),
    {
      id: "body",
      role: "body" as const,
      startSec: args.startSec,
      endSec: args.endSec,
      removals: [],
    },
  ];
  const canvas = { ...CANVAS_BY_ASPECT[aspect], fps: 30, background: "#000000" };
  const hookYPct = vertical ? 31 : 14;
  const hookWidthPct = 86;
  const hookStyle: TextStyle = {
    fontId: "montserrat-extrabold",
    sizePct: vertical ? 3.6 : 6,
    color: "#FFFFFF",
    outlinePct: vertical ? 0 : 8,
    outlineColor: "#000000",
    uppercase: false,
    lineHeight: 1.18,
    letterSpacing: 0,
    align: "center",
    shadow: null,
    box: null,
  };
  // AI hooks range from five words to a paragraph — start a long one at a
  // size that fits the space it has (above the video) rather than off-canvas.
  hookStyle.sizePct = fitTextSizePct({
    text: args.hook,
    style: hookStyle,
    canvas,
    widthPct: hookWidthPct,
    maxHeightPct: vertical ? hookYPct - 4 : 24,
  });

  return {
    version: CLIP_EDIT_DOC_VERSION,
    canvas,
    sections,
    media: [],
    video: {
      fit: vertical ? "contain" : "cover",
      yPct: 50,
      panXPct: 50,
      panYPct: 50,
      scalePct: 100,
      radiusPct: 0,
    },
    layers: [
      {
        id: "hook",
        type: "text",
        role: "hook",
        visible: true,
        text: args.hook,
        xPct: 50,
        // A 16:9 source centered in a 9:16 canvas spans ~34%–66%. The hook's
        // bottom edge sits just above it; captions' top edge just below.
        yPct: hookYPct,
        anchor: vertical ? "bottom" : "center",
        widthPct: hookWidthPct,
        fitHeightPct: null,
        sectionId: null,
        style: hookStyle,
      },
      {
        id: "captions",
        type: "captions",
        visible: true,
        xPct: 50,
        yPct: vertical ? 69 : 84,
        anchor: vertical ? "top" : "center",
        style: {
          fontId: "montserrat-extrabold",
          sizePct: vertical ? 3.2 : 5.5,
          color: "#FFFFFF",
          outlinePct: 8,
          outlineColor: "#000000",
          uppercase: true,
          align: "center",
          lineHeight: 1.18,
          letterSpacing: 0,
          shadow: null,
          box: null,
        },
        maxWordsPerCue: 3,
        maxCharsPerCue: 18,
        highlightColor: "#FFE14D",
        showPunctuation: false,
      },
    ],
    wordEdits: {},
  };
}

/**
 * Parse an untrusted / older document. Returns the validation error instead
 * of throwing so API routes can 400 with a useful message.
 */
export function parseDoc(
  raw: unknown,
): { ok: true; doc: ClipEditDoc } | { ok: false; error: string } {
  const migrated = migrateDoc(raw);
  const result = clipEditDocSchema.safeParse(migrated);
  if (!result.success) {
    const issue = result.error.issues[0];
    return {
      ok: false,
      error: `Invalid clip edit document at ${issue?.path.join(".") || "(root)"}: ${issue?.message ?? "unknown"}`,
    };
  }
  return { ok: true, doc: result.data };
}

/** Upgrade older document versions to the current shape. v1 is the first
 *  version, so this is the identity for now — the seam exists so v2 has
 *  somewhere to go. */
function migrateDoc(raw: unknown): unknown {
  return raw;
}

export function findHookLayer(doc: ClipEditDoc): TextLayer | null {
  for (const layer of doc.layers) {
    if (layer.type === "text" && layer.role === "hook") return layer;
  }
  return null;
}

export function findCaptionsLayer(doc: ClipEditDoc): CaptionsLayer | null {
  for (const layer of doc.layers) {
    if (layer.type === "captions") return layer;
  }
  return null;
}
