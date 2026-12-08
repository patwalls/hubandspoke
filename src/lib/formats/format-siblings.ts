// format-copy M4: "the same format in other brands" on a format's page —
// how many posts it has there and its views per post, so a producer setting
// up (or tuning) a format sees which brand's version is worth copying from
// without flipping between brands' format pages.
//
// Two formats are "the same" when one was copied from the other
// (copied_from_format_id, either direction) or their names match once case,
// punctuation and "w/" vs "with" are ignored ("Repackage Section w/ Hook" ≡
// "Repackage Section With Hook", "Full Video On X!" ≡ "Full Video on X").
// Names are identifiers here, not content — structural normalisation only.

import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { brands, formats, productionItems } from "@/lib/db/schema";

export interface SiblingCandidate {
  id: string;
  name: string;
  brand: string;
  copiedFromFormatId: string | null;
}

export interface FormatSibling {
  id: string;
  name: string;
  brand: string;
  brandLabel: string;
  posts: number;
  avgViews: number;
}

/** Name → comparison key. "Repackage Section w/ Hook" → "repackage section with hook". */
export function formatNameKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/\bw\//g, "with ")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** The formats in OTHER brands that are the same format as `target`. */
export function matchSiblings<T extends SiblingCandidate>(target: SiblingCandidate, all: T[]): T[] {
  const key = formatNameKey(target.name);
  return all.filter(
    (f) =>
      f.id !== target.id &&
      f.brand !== target.brand &&
      ((key !== "" && formatNameKey(f.name) === key) ||
        f.id === target.copiedFromFormatId ||
        f.copiedFromFormatId === target.id),
  );
}

/** Most-posted first; a sibling with no published posts goes last. */
export function rankSiblings(rows: FormatSibling[]): FormatSibling[] {
  return [...rows].sort((a, b) => b.posts - a.posts || b.avgViews - a.avgViews || a.brandLabel.localeCompare(b.brandLabel));
}

/** Same format in other brands, with published posts + views per post
 *  (views per post counts posts that have view data, like the page's own
 *  "Avg Views / Post" tile). */
export async function formatSiblings(target: SiblingCandidate): Promise<FormatSibling[]> {
  const all = await db
    .select({
      id: formats.id,
      name: formats.name,
      brand: formats.brand,
      copiedFromFormatId: formats.copiedFromFormatId,
      brandLabel: brands.label,
    })
    .from(formats)
    .innerJoin(brands, eq(brands.slug, formats.brand))
    .where(ne(formats.brand, target.brand));
  const matched = matchSiblings(target, all);
  if (matched.length === 0) return [];

  const stats = await db
    .select({
      brand: productionItems.brand,
      format: productionItems.format,
      posts: sql<number>`count(*)::int`,
      totalViews: sql<number>`coalesce(sum(${productionItems.views}), 0)::bigint`,
      withViews: sql<number>`count(*) FILTER (WHERE ${productionItems.views} > 0)::int`,
    })
    .from(productionItems)
    .where(
      and(
        eq(productionItems.status, "Published"),
        sql`${productionItems.publishedDate} IS NOT NULL`,
        inArray(productionItems.brand, [...new Set(matched.map((m) => m.brand))]),
        inArray(productionItems.format, [...new Set(matched.map((m) => m.name))]),
      ),
    )
    .groupBy(productionItems.brand, productionItems.format);
  const byKey = new Map(stats.map((s) => [`${s.brand}\u0000${s.format}`, s]));

  return rankSiblings(
    matched.map((m) => {
      const s = byKey.get(`${m.brand}\u0000${m.name}`);
      const withViews = Number(s?.withViews ?? 0);
      return {
        id: m.id,
        name: m.name,
        brand: m.brand,
        brandLabel: m.brandLabel,
        posts: Number(s?.posts ?? 0),
        avgViews: withViews ? Math.round(Number(s?.totalViews ?? 0) / withViews) : 0,
      };
    }),
  );
}
