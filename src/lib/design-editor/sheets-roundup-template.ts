/**
 * The "Google Sheets roundup" preset (format "Google Sheets UI", 2026-12):
 * one 4:5 image of a Google Sheets screenshot on black: the file name is
 * the topic ("boring software businesses"), and a table of businesses from
 * the brand's videos with three columns (business / what it does / MRR at
 * time of episode), names in lavender cells, descriptions in yellow, the
 * money in green.
 *
 * Built to be filled by a ROUNDUP (roundup-fill.ts): each row is a
 * different video's business, found by searching the brand's whole
 * archive for the post's topic. A single-video fill can use it too (a
 * founder's several products), but the hints are written for the roundup.
 *
 * Rows are separate text slots, so a row the AI leaves empty disappears
 * and leaves a blank sheet row (the cell colours stay: one rect per column,
 * the page's element budget is 100).
 */
import { IG_PORTRAIT, newElementId, type DesignDoc, type DesignElement, type DesignPage, type DesignRectElement } from "./doc";
import { ai, baseText, text } from "./shared";

export const SHEETS_ROUNDUP_TEMPLATE = "sheets-roundup-v1";
/** Business rows in the table (sheet rows 5–15 in the screenshot). */
export const SHEETS_ROUNDUP_ROWS = 11;

const INK = "#1F1F1F";
const MUTED = "#5F6368";
const GRID = "#E1E3E6";
const LAVENDER = "#E8DEF8";
const BUTTER = "#FFF6D5";
const MONEY = "#188038";
const BLUE = "#1A73E8";

const SAMPLE_ROWS: [string, string, string][] = [
  ["Postiz", "social scheduling SaaS", "$143,000"],
  ["GojiberryAI", "sales outreach SaaS", "about $30,000"],
  ["Angel Match", "investor database SaaS", "$29,000"],
  ["Voicy", "AI dictation SaaS", "$16,000-$20,000"],
  ["BlogToPin", "Pinterest marketing SaaS", "$16,000"],
  ["SiteGPT", "AI website chatbot SaaS", "$13,000"],
  ["Bulk Mockup", "Photoshop automation plugin", "about $12,000-$13,000"],
  ["Elephas", "macOS AI assistant software", "around $12,000"],
  ["Visualizee", "AI architecture rendering SaaS", "close to $10,000"],
  ["Lancer", "Upwork acquisition SaaS", "$10,000"],
  ["ChartDB", "database visualization SaaS", "about $9,000"],
];

function rect(name: string, box: { x: number; y: number; w: number; h: number }, color: string, radius = 0): DesignRectElement {
  return { id: newElementId("r"), name, type: "rect", ...box, opacity: 1, locked: false, slot: null, stack: null, fill: { color, alpha: 1 }, gradientTo: null, gradientDirection: "down", radius };
}

export function buildSheetsRoundupPage(): DesignPage {
  const { width: W } = IG_PORTRAIT;
  const card = { x: 30, y: 40, w: W - 60, h: 1270 };
  const els: DesignElement[] = [];
  els.push(rect("Sheet window", card, "#FFFFFF", 36));

  // ── Title bar: icon, file name, menus, Share ──
  els.push(rect("Sheets icon", { x: 62, y: 70, w: 52, h: 68 }, "#0F9D58", 8));
  els.push(rect("Sheets icon grid", { x: 74, y: 94, w: 28, h: 30 }, "#FFFFFF", 3));
  els.push(
    text("File name", { x: 132, y: 64, w: 680, h: 44 }, [{ text: "boring software businesses" }], baseText({ fontId: "inter-regular", sizePx: 34, lineHeight: 1.2, color: INK, autoFit: true, minSizePx: 20 }), {
      slot: ai("The spreadsheet's file name: the roundup's topic in 2–5 words, all lowercase, no punctuation (\"boring software businesses\", \"apps built by solo founders\")."),
    }),
  );
  els.push(text("Menus", { x: 132, y: 112, w: 700, h: 32 }, [{ text: "File   Edit   View   Insert   Format   Data   Tools   Extensions   Help" }], baseText({ fontId: "inter-regular", sizePx: 22, lineHeight: 1.3, color: "#444746" })));
  els.push(rect("Share button", { x: 850, y: 80, w: 172, h: 58 }, "#C2E7FF", 29));
  els.push(text("Share", { x: 850, y: 80, w: 172, h: 58 }, [{ text: "Share" }], baseText({ fontId: "inter-semibold", sizePx: 26, lineHeight: 1.2, color: "#001D35", align: "center", valign: "middle" })));

  // ── Toolbar + formula bar ──
  els.push(rect("Toolbar", { x: 50, y: 164, w: W - 100, h: 58 }, "#EDF2FA", 29));
  els.push(text("Toolbar icons", { x: 76, y: 164, w: W - 150, h: 58 }, [{ text: "Menus      100%      $     %     .0     .00     123      Default      –   10   +      B    I    S    A" }], baseText({ fontId: "inter-regular", sizePx: 21, lineHeight: 1.2, color: "#444746", valign: "middle" })));
  els.push(text("Cell name", { x: 62, y: 238, w: 120, h: 40 }, [{ text: "A1" }], baseText({ fontId: "inter-regular", sizePx: 22, lineHeight: 1.2, color: INK, valign: "middle" })));
  els.push(text("fx", { x: 200, y: 238, w: 80, h: 40 }, [{ text: "fx" }], baseText({ fontId: "inter-regular", sizePx: 22, lineHeight: 1.2, color: MUTED, valign: "middle" })));
  els.push(rect("Formula bar rule", { x: 30, y: 290, w: W - 60, h: 2 }, GRID));

  // ── The grid ──
  const gutter = { x: 30, w: 60 };
  const cols = [
    { letter: "A", x: 90, w: 290 },
    { letter: "B", x: 380, w: 320 },
    { letter: "C", x: 700, w: 290 },
    { letter: "D", x: 990, w: 60 },
  ];
  const headerY = 300;
  const headerH = 40;
  const rowH = 44;
  const rows = 20;
  const top = headerY + headerH;
  const bottom = top + rows * rowH;
  const rowY = (sheetRow: number) => top + (sheetRow - 1) * rowH;

  els.push(rect("Column headers", { x: 30, y: headerY, w: W - 60, h: headerH }, "#F8F9FA"));
  els.push(rect("Row numbers", { x: gutter.x, y: top, w: gutter.w, h: rows * rowH }, "#F8F9FA"));
  for (const c of cols) {
    els.push(text(`Column ${c.letter}`, { x: c.x, y: headerY, w: c.w, h: headerH }, [{ text: c.letter }], baseText({ fontId: "inter-regular", sizePx: 20, lineHeight: 1.2, color: MUTED, align: "center", valign: "middle" })));
  }
  // Every row number in one text box: one line per row, the line pitch the row height.
  els.push(
    text("Row numbers", { x: gutter.x, y: top, w: gutter.w, h: rows * rowH }, [{ text: Array.from({ length: rows }, (_, i) => String(i + 1)).join("\n") }], baseText({
      fontId: "inter-regular", sizePx: 20, lineHeight: rowH / 20, color: MUTED, align: "center",
    })),
  );

  // Cell colours under the grid lines: names lavender, descriptions yellow.
  const first = 5;
  els.push(rect("Business cells", { x: cols[0].x, y: rowY(first), w: cols[0].w, h: SHEETS_ROUNDUP_ROWS * rowH }, LAVENDER));
  els.push(rect("What-it-does cells", { x: cols[1].x, y: rowY(first), w: cols[1].w, h: SHEETS_ROUNDUP_ROWS * rowH }, BUTTER));

  for (let r = 0; r <= rows; r++) els.push(rect("Grid line", { x: 30, y: top + r * rowH - 1, w: W - 60, h: 2 }, GRID));
  for (const x of [gutter.x + gutter.w, ...cols.slice(1).map((c) => c.x)]) els.push(rect("Grid line", { x: x - 1, y: headerY, w: 2, h: bottom - headerY }, GRID));

  // The selected cell (A1), as in a fresh screenshot.
  els.push(rect("Selected cell", { x: cols[0].x, y: rowY(1) - 1, w: cols[0].w, h: rowH + 2 }, BLUE));
  els.push(rect("Selected cell fill", { x: cols[0].x + 3, y: rowY(1) + 2, w: cols[0].w - 6, h: rowH - 4 }, "#FFFFFF"));
  els.push(rect("Selection handle", { x: cols[0].x + cols[0].w - 6, y: rowY(1) + rowH - 6, w: 12, h: 12 }, BLUE, 6));

  // Header row (sheet row 4).
  const cell = (c: (typeof cols)[number], sheetRow: number) => ({ x: c.x + 10, y: rowY(sheetRow) + 5, w: c.w - 18, h: rowH - 10 });
  const headers: [string, string][] = [
    ["business:", "The first column's header, lowercase with a colon: \"business:\" (or \"app:\", \"founder:\" if the topic is about those)."],
    ["what it does:", "The second column's header, lowercase with a colon: \"what it does:\"."],
    ["MRR at time of episode:", "The third column's header, with a colon: \"MRR at time of episode:\" — or what the third column holds when the topic calls for another number (\"revenue at time of episode:\")."],
  ];
  headers.forEach(([sample, hint], i) => {
    els.push(text(`Header ${i + 1}`, cell(cols[i], 4), [{ text: sample }], baseText({ fontId: "inter-bold", sizePx: 23, lineHeight: 1.2, color: "#000000", valign: "middle", autoFit: true, minSizePx: 14 }), { slot: ai(hint) }));
  });

  SAMPLE_ROWS.slice(0, SHEETS_ROUNDUP_ROWS).forEach(([name, what, mrr], i) => {
    const sheetRow = first + i;
    const n = i + 1;
    const leave = " Leave EMPTY only if fewer businesses fit the topic.";
    const style = (over: Parameters<typeof baseText>[0]) => baseText({ fontId: "inter-regular", sizePx: 22, lineHeight: 1.2, color: "#000000", valign: "middle", autoFit: true, minSizePx: 13, ...over });
    els.push(text(`Row ${n} business`, cell(cols[0], sheetRow), [{ text: name }], style({}), { slot: ai(`Row ${n}: the business's name, as its video names it (1–3 words). One business per row, each from a different video.${leave}`) }));
    els.push(text(`Row ${n} what it does`, cell(cols[1], sheetRow), [{ text: what }], style({}), { slot: ai(`Row ${n}: what that business is, 2–4 lowercase words in the column's style ("social scheduling SaaS", "Photoshop automation plugin").${leave}`) }));
    els.push(text(`Row ${n} MRR`, cell(cols[2], sheetRow), [{ text: mrr }], style({ fontId: "inter-semibold", color: MONEY }), { slot: ai(`Row ${n}: its monthly revenue when the episode aired, exactly as the video states it ("$143,000", "about $30,000", "$16,000-$20,000"). Rows go highest first.${leave}`) }));
  });

  // Sheet tabs.
  els.push(rect("Sheet tabs", { x: 30, y: bottom + 2, w: W - 60, h: card.y + card.h - bottom - 30 }, "#F8F9FA"));
  els.push(text("Sheet tab", { x: 62, y: bottom + 14, w: 400, h: 44 }, [{ text: "+     ≡     Sheet1" }], baseText({ fontId: "inter-semibold", sizePx: 24, lineHeight: 1.2, color: "#0B57D0", valign: "middle" })));

  return { id: newElementId("page"), background: "#000000", elements: els };
}

export function buildSheetsRoundupTemplate(): DesignDoc {
  return { version: 1, canvas: { ...IG_PORTRAIT }, template: SHEETS_ROUNDUP_TEMPLATE, pages: [buildSheetsRoundupPage()] };
}
