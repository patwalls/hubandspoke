import { BadgeCheck } from "lucide-react";
import { viewsProvenance } from "@/lib/views-provenance";

/**
 * A view count with its provenance marker: ✓ for Sprout-verified, ~ for
 * likes-based estimates, nothing for public counts. Hover says which.
 * One component so every list marks views the same way.
 */
export function ViewsCount({
  views,
  postType,
  viewsEstimated,
  viewsSource,
  format = (n) => n.toLocaleString("en-US"),
  empty = "-",
  iconClassName = "h-3.5 w-3.5",
  align,
}: {
  views: number | null | undefined;
  postType: string | null | undefined;
  viewsEstimated: boolean | null | undefined;
  viewsSource?: string | null;
  format?: (n: number) => string;
  empty?: string;
  iconClassName?: string;
  /** Table columns: the marker on the outer side hangs into the cell padding so the digits line up
   *  with the column — `left` hangs the ~, `right` hangs the ✓. Omit outside tables. */
  align?: "left" | "right";
}) {
  if (views == null) return <>{empty}</>;
  const p = viewsProvenance({ postType, viewsEstimated, viewsSource });
  return (
    <span title={p.label ?? undefined} aria-label={p.label ? `${format(views)} views. ${p.label}` : undefined} className="inline-flex items-center">
      {p.kind === "estimated" && (
        <span className={align === "left" ? "-ml-[0.7em] inline-block w-[0.7em] text-muted-foreground" : "text-muted-foreground"}>~</span>
      )}
      <span>{format(views)}</span>
      {p.kind === "sprout" && <BadgeCheck aria-hidden className={`ml-1 ${align === "right" ? "-mr-[18px]" : ""} ${iconClassName} shrink-0 text-emerald-600 dark:text-emerald-400`} />}
    </span>
  );
}
