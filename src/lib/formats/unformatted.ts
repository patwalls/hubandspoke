import { NO_FORMAT } from "@/lib/multi-filter";

/** The Content list's own default window (content-view.tsx), so the count
 *  on the Formats page matches what the link opens. */
export const UNFORMATTED_WINDOW_DAYS = 90;

/** The Content list filtered to published posts with no format. */
export function unformattedContentHref(brand: string): string {
  const qs = new URLSearchParams({ format: NO_FORMAT });
  return `/${brand}/content?${qs.toString()}`;
}

/** The Formats page's one line, or null when there is nothing to say: a
 *  brand with no formats yet (every post would count) or nothing missing. */
export function unformattedLine(args: { count: number; formatCount: number }): string | null {
  if (args.formatCount === 0 || args.count <= 0) return null;
  const n = args.count.toLocaleString("en-US");
  return `${n} ${args.count === 1 ? "post" : "posts"} from the last ${UNFORMATTED_WINDOW_DAYS} days ${args.count === 1 ? "has" : "have"} no format`;
}
