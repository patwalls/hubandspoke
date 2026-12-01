import { CompareBrandsLink } from "./compare-brands-link";

/**
 * The top of every brand dashboard: title, subtitle and the "Compare every
 * brand's week" link (brands-at-a-glance M2). One component for both
 * dashboards — ContentReport and the MATG one — because the link is also what
 * records this browser's brand visits: a dashboard that drew its own header
 * without it (MATG did until 2026-12-01) never counted as a brand, so a scan
 * through three brands that included MATG only counted two and the link
 * never showed.
 */
export function DashboardHeader({ brand }: { brand: string }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div>
        <h1 className="text-xl sm:text-2xl font-semibold text-foreground">
          Content Command Center
        </h1>
        <p className="text-xs sm:text-sm text-muted-foreground mt-1">
          Track content production across all platforms
        </p>
      </div>
      <CompareBrandsLink brand={brand} />
    </div>
  );
}
