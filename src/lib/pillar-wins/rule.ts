// "Clips from this video are winning": a long video whose published clips beat
// the brand's usual clip earns a quiet chip in the clip queue, beside the
// ideas still waiting to be cut from it. Pure so the rule is unit-tested; the
// rows come from ./query.ts.

import { compactViews } from "@/lib/channel-reach";

export interface ClipViewsRow {
  /** The long (pillar) video the clip was cut from. */
  pillarId: string;
  views: number;
}

export interface PillarWin {
  /** Published clips from this video in the window. */
  clips: number;
  /** Median views of those clips. */
  median: number;
  /** Median views of every published clip of the brand in the window. */
  usual: number;
  /** median / usual. */
  ratio: number;
}

/** Fewer published clips than this across the brand and "usual" is noise. */
export const PILLAR_WINS_MIN_BRAND_CLIPS = 10;
/** A video's clips must beat the brand's usual clip by this much. */
export const PILLAR_WINS_MIN_RATIO = 1.5;
export const PILLAR_WINS_WINDOW_DAYS = 90;

export function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** Videos whose clips beat the brand's usual clip, keyed by pillar id. */
export function pillarWins(rows: ClipViewsRow[]): Record<string, PillarWin> {
  if (rows.length < PILLAR_WINS_MIN_BRAND_CLIPS) return {};
  const usual = median(rows.map((r) => r.views));
  if (usual <= 0) return {};
  const byPillar = new Map<string, number[]>();
  for (const r of rows) {
    const list = byPillar.get(r.pillarId) ?? [];
    list.push(r.views);
    byPillar.set(r.pillarId, list);
  }
  const out: Record<string, PillarWin> = {};
  for (const [pillarId, views] of byPillar) {
    const m = median(views);
    const ratio = m / usual;
    if (ratio >= PILLAR_WINS_MIN_RATIO) out[pillarId] = { clips: views.length, median: m, usual, ratio };
  }
  return out;
}

/** The chip's text and tooltip. */
export function pillarWinLabel(w: PillarWin): { text: string; title: string } {
  const x = w.ratio >= 10 ? Math.round(w.ratio) : Math.round(w.ratio * 10) / 10;
  const clips = w.clips === 1 ? "Its 1 published clip got" : `Its ${w.clips} published clips got a median of`;
  return {
    text: `clips ${x}× usual`,
    title: `${clips} ${compactViews(w.median)} views; this brand's clips usually get ${compactViews(w.usual)} (last ${PILLAR_WINS_WINDOW_DAYS} days). Worth cutting more from this video.`,
  };
}
