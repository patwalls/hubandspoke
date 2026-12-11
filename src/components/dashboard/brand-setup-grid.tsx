"use client";

import Link from "next/link";
import { cn } from "@/lib/utils";
import { trackUsage } from "@/lib/usage/track";
import type { BrandSetupRow } from "@/lib/brand-setup/grid";
import type { BrandSetupHint } from "@/lib/brand-setup/hints";

/**
 * The all-brands setup grid on /all/accounts (brand-setup M2 + M4). One row
 * per brand; every cell links to the brand's section, so a gap is one click
 * from being filled.
 */
export function BrandSetupGrid({ rows }: { rows: BrandSetupRow[] }) {
  const withGaps = rows.filter((r) => r.emptySections > 0).length;
  const failing = rows.filter((r) => r.sync.tone === "error").length;

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-lg font-semibold">Brand setup</h1>
        <p className="text-sm text-muted-foreground mt-1" data-testid="brand-setup-summary">
          {[
            withGaps === 0
              ? "Every brand has accounts, brand assets and formats"
              : `${withGaps} of ${rows.length} brands have something still empty`,
            failing > 0 ? `${failing} brand${failing === 1 ? "" : "s"} with accounts failing to sync` : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      </div>

      <div className="rounded-md border overflow-x-auto">
        <table className="w-full text-sm" aria-label="Brand setup">
          <thead className="bg-muted/40 text-xs text-muted-foreground">
            <tr>
              <th className="text-left font-medium px-3 py-2">Brand</th>
              <th className="text-left font-medium px-3 py-2">Accounts</th>
              <th className="text-left font-medium px-3 py-2">Brand assets</th>
              <th className="text-left font-medium px-3 py-2">Formats</th>
              <th className="text-left font-medium px-3 py-2">Sync</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {rows.map((r) => (
              <tr key={r.slug} data-testid={`brand-setup-row-${r.slug}`} className="align-top">
                <td className="px-3 py-2 font-medium min-w-28">{r.label}</td>
                <CountCell brand={r.slug} section="accounts" hint={r.accounts} href={`/${r.slug}/accounts`} />
                <CountCell
                  brand={r.slug}
                  section="brand-assets"
                  hint={r.brandAssets}
                  href={`/${r.slug}/accounts/brand-assets`}
                />
                <CountCell brand={r.slug} section="formats" hint={r.formats} href={`/${r.slug}/formats`} />
                <td className="px-3 py-2" data-testid="cell-sync">
                  <Link
                    href={`/${r.slug}/accounts`}
                    onClick={() => trackUsage(`brand-setup-grid:open:sync:${r.sync.tone}`, r.slug)}
                    className={cn(
                      "hover:underline whitespace-nowrap",
                      r.sync.tone === "error" && "text-destructive font-medium",
                      r.sync.tone === "ok" && "text-muted-foreground",
                      r.sync.tone === "empty" && "text-muted-foreground/60 italic",
                    )}
                  >
                    {r.sync.text}
                  </Link>
                  {r.sync.failures.length > 0 && (
                    <ul className="mt-1 space-y-0.5 text-xs text-muted-foreground">
                      {r.sync.failures.slice(0, 3).map((f) => (
                        <li key={`${f.platform}:${f.handle}:${f.label}`} title={f.hint} className="whitespace-nowrap">
                          {f.platform} @{f.handle} · {f.label}
                        </li>
                      ))}
                      {r.sync.failures.length > 3 && <li>+{r.sync.failures.length - 3} more</li>}
                    </ul>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function CountCell({
  brand,
  section,
  hint,
  href,
}: {
  brand: string;
  section: string;
  hint: BrandSetupHint;
  href: string;
}) {
  return (
    <td className="px-3 py-2" data-testid={`cell-${section}`}>
      <Link
        href={href}
        onClick={() => trackUsage(`brand-setup-grid:open:${section}:${hint.empty ? "empty" : "set"}`, brand)}
        className={cn(
          "hover:underline tabular-nums whitespace-nowrap",
          hint.empty ? "text-muted-foreground/60 italic" : "text-foreground",
        )}
      >
        {hint.text}
      </Link>
    </td>
  );
}
