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
  const clips = w.clips === 1 ? "Its 1 published clip got" : `Its ${w.clips} published clips got a median of`;
  return {
    text: `clips ${ratioText(w.ratio)} usual`,
    title: `${clips} ${compactViews(w.median)} views; this brand's clips usually get ${compactViews(w.usual)} (last ${PILLAR_WINS_WINDOW_DAYS} days). Worth cutting more from this video.`,
  };
}

function ratioText(ratio: number): string {
  return `${ratio >= 10 ? Math.round(ratio) : Math.round(ratio * 10) / 10}×`;
}

/** M2: the queue's "From winning videos" filter keeps a row when its long
 *  video's clips win. Rows with no long video never match. */
export function fromWinningVideo(
  item: { pillarContentItemId?: string | null },
  wins: Record<string, PillarWin>,
): boolean {
  return !!item.pillarContentItemId && !!wins[item.pillarContentItemId];
}

/** M3: the one quiet line on a winning video's Clip ideas tab. */
export function pillarWinLine(w: PillarWin, ideasLeft: number): string {
  const head =
    w.clips === 1
      ? `This video's clip got ${ratioText(w.ratio)} this brand's usual clip`
      : `Clips from this video got ${ratioText(w.ratio)} this brand's usual clip`;
  if (ideasLeft <= 0) return `${head}. Every idea here is used; worth generating more.`;
  return `${head}. ${ideasLeft} ${ideasLeft === 1 ? "idea" : "ideas"} left to cut.`;
}

/** M4: a long video still worth cutting from — its clips win and it has
 *  ideas waiting in the queue. */
export interface WorthCutting {
  pillarId: string;
  title: string;
  win: PillarWin;
  ideasLeft: number;
}

/** Videos with open ideas, biggest win first; videos with nothing left drop out. */
export function worthCutting(
  wins: Record<string, PillarWin>,
  videos: { pillarId: string; title: string | null; ideasLeft: number }[],
  limit: number,
): WorthCutting[] {
  return videos
    .filter((v) => v.ideasLeft > 0 && wins[v.pillarId])
    .map((v) => ({ pillarId: v.pillarId, title: v.title?.trim() || "Untitled", win: wins[v.pillarId], ideasLeft: v.ideasLeft }))
    .sort((a, b) => b.win.ratio - a.win.ratio || b.ideasLeft - a.ideasLeft)
    .slice(0, limit);
}

/** M4: the email's line for one video. */
export function worthCuttingLine(v: WorthCutting): string {
  return `${v.title} — clips ${ratioText(v.win.ratio)} usual, ${v.ideasLeft} ${v.ideasLeft === 1 ? "idea" : "ideas"} left`;
}
