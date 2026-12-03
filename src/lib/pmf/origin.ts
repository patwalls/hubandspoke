/**
 * Where a published post came from, read off `production_items.created_via`
 * (the provenance string every insert site writes — src/lib/services/item-created.ts).
 *
 *   made    — the row was created inside Hub & Spoke (an idea, a cross-post,
 *             a repost, a manual create, an editor) and later published.
 *   pulled  — a sync found the post already live on the platform and brought
 *             it in. Nobody made it here.
 *   unknown — rows from before provenance was recorded (2026-05-12).
 */
export type Origin = "made" | "pulled" | "unknown";

export function originOf(createdVia: string | null): Origin {
  if (!createdVia) return "unknown";
  return createdVia.startsWith("sync:") ? "pulled" : "made";
}

// Plain names for the ways a post gets made here or pulled in. Several
// provenance strings fold into one name.
const HOW: ReadonlyArray<[match: string, label: string]> = [
  ["service:clip-idea-generate", "Clips from AI ideas"],
  ["service:start-over-descript", "Clips from AI ideas"],
  ["clip-editor", "Clips from AI ideas"],
  ["cron:threshold-monitor-sweep", "Repurposed after a post took off"],
  ["api:cross-post", "Cross-posts"],
  ["api:repost", "Reposts"],
  ["api:repurpose", "Repurposed by hand"],
  ["design-editor", "Designs"],
  ["newsletter-slots-sweep", "Newsletters drafted here"],
  ["api:create", "Created by hand"],
  ["api:duplicate", "Created by hand"],
  ["api:upload", "Uploads"],
  ["sync:account-content", "Social feeds"],
  ["sync:beehiiv", "beehiiv"],
  ["sync:hubspot", "HubSpot email"],
  ["sync:klaviyo", "Klaviyo"],
];

/** How the post came to exist, in words: "Cross-posts", "Social feeds". */
export function howLabel(createdVia: string | null): string {
  if (!createdVia) return "Unknown";
  for (const [match, label] of HOW) if (createdVia.startsWith(match)) return label;
  return createdVia.startsWith("sync:") ? "Other feeds" : "Other, made here";
}

/** Published posts on one day, for one brand, from one provenance string. */
export interface PublishedRow {
  /** YYYY-MM-DD, UTC, the day it was published. */
  day: string;
  brand: string;
  createdVia: string | null;
  n: number;
}

export interface OriginSplit {
  made: number;
  pulled: number;
  /** made / (made + pulled), or null when nothing was published. */
  share: number | null;
}

export interface OriginReport {
  /** Rolling 7-day weeks ending today, oldest first. */
  weeks: (OriginSplit & { start: string; end: string })[];
  /** The last 28 days, and the 28 before them. */
  month: OriginSplit;
  prevMonth: OriginSplit;
  byBrand: (OriginSplit & { brand: string; label: string })[];
  byHow: { label: string; origin: Origin; n: number }[];
}

const DAY_MS = 86_400_000;
const ago = (day: string, today: string) =>
  Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) / DAY_MS);
const back = (today: string, n: number) =>
  new Date(Date.parse(`${today}T00:00:00Z`) - n * DAY_MS).toISOString().slice(0, 10);

function split(made: number, pulled: number): OriginSplit {
  return { made, pulled, share: made + pulled > 0 ? made / (made + pulled) : null };
}

/** Made-here vs pulled-in, by week, by brand and by how. Unknown-origin rows are left out. */
export function buildOrigin(
  rows: PublishedRow[],
  today: string,
  brandLabels: Map<string, string>,
  weekCount = 26,
): OriginReport {
  const weekly = Array.from({ length: weekCount }, () => ({ made: 0, pulled: 0 }));
  const month = { made: 0, pulled: 0 };
  const prev = { made: 0, pulled: 0 };
  const brands = new Map<string, { made: number; pulled: number }>();
  const hows = new Map<string, { origin: Origin; n: number }>();

  for (const r of rows) {
    const origin = originOf(r.createdVia);
    if (origin === "unknown") continue;
    const age = ago(r.day, today);
    if (age < 0) continue;
    const w = weekCount - 1 - Math.floor(age / 7);
    if (w >= 0) weekly[w][origin] += r.n;
    if (age < 28) {
      month[origin] += r.n;
      const b = brands.get(r.brand) ?? { made: 0, pulled: 0 };
      b[origin] += r.n;
      brands.set(r.brand, b);
      const label = howLabel(r.createdVia);
      const h = hows.get(label) ?? { origin, n: 0 };
      h.n += r.n;
      hows.set(label, h);
    } else if (age < 56) {
      prev[origin] += r.n;
    }
  }

  return {
    weeks: weekly.map((w, i) => ({
      ...split(w.made, w.pulled),
      start: back(today, (weekCount - i) * 7 - 1),
      end: back(today, (weekCount - 1 - i) * 7),
    })),
    month: split(month.made, month.pulled),
    prevMonth: split(prev.made, prev.pulled),
    byBrand: [...brands]
      .map(([brand, b]) => ({ brand, label: brandLabels.get(brand) ?? brand, ...split(b.made, b.pulled) }))
      .sort((a, b) => b.made + b.pulled - (a.made + a.pulled)),
    byHow: [...hows].map(([label, h]) => ({ label, ...h })).sort((a, b) => b.n - a.n),
  };
}
