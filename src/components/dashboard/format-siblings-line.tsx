"use client";

// format-copy M4: one quiet line under a format's title — the same format in
// other brands, with its posts and views per post there, each a link to that
// brand's version. Renders nothing when no other brand runs it.
// Data: GET /api/formats/[id] → siblings (src/lib/formats/format-siblings.ts).

import { useEffect } from "react";
import Link from "next/link";
import { trackUsage } from "@/lib/usage/track";

export interface FormatSiblingView {
  id: string;
  name: string;
  brand: string;
  brandLabel: string;
  posts: number;
  avgViews: number;
}

const SHOWN = 4;

function compact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
  return String(n);
}

export function FormatSiblingsLine({
  brand,
  formatId,
  siblings,
}: {
  brand: string;
  formatId: string;
  siblings: FormatSiblingView[] | undefined;
}) {
  const count = siblings?.length ?? 0;
  useEffect(() => {
    if (count > 0) trackUsage("formats:siblings:shown", brand);
  }, [brand, formatId, count]);
  if (!siblings || count === 0) return null;

  const shown = siblings.slice(0, SHOWN);
  const rest = siblings.slice(SHOWN);
  return (
    <p className="text-sm text-muted-foreground px-2" data-testid="format-siblings">
      <span>Also in </span>
      {shown.map((s, i) => (
        <span key={s.id}>
          {i > 0 && <span aria-hidden> · </span>}
          <Link
            href={`/${s.brand}/formats/${s.id}`}
            onClick={() => trackUsage("formats:siblings:open", brand)}
            className="text-foreground underline-offset-2 hover:underline"
            title={s.name}
          >
            {s.brandLabel}
          </Link>{" "}
          <span className="tabular-nums">
            {s.posts === 0
              ? "(no posts yet)"
              : `${compact(s.avgViews)}/post (${s.posts.toLocaleString()} post${s.posts === 1 ? "" : "s"})`}
          </span>
        </span>
      ))}
      {rest.length > 0 && (
        <span title={rest.map((s) => s.brandLabel).join(", ")}> · +{rest.length} more</span>
      )}
    </p>
  );
}
