import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/auth-guards";
import { getClippableFormats } from "@/lib/db/formats";
import { listNewsletterFormats } from "@/lib/services/newsletter-drafter/queries";
import { buildQueueTabs, queueTabHref } from "@/lib/queue-tabs";

/**
 * GET /api/queue/tabs?brand=<slug>
 *
 * The brand's Queue tabs as links — the nav's Queue menu (chevron beside the
 * Queue section tab) fetches this when it is first opened, so a curator can
 * jump straight to "Cross-post" without waiting on the All tab first.
 * Same list as the Queue page's own tab row (lib/queue-tabs.ts).
 * `{ tabs: [] }` for "all" or a missing brand.
 */
export async function GET(request: NextRequest) {
  const guard = await requireSession();
  if (guard.response) return guard.response;

  const brand = request.nextUrl.searchParams.get("brand")?.trim() ?? "";
  if (!brand || brand === "all") {
    return NextResponse.json({ tabs: [] });
  }
  const [clippable, newsletterFormats] = await Promise.all([
    getClippableFormats(brand),
    listNewsletterFormats(brand),
  ]);
  const tabs = buildQueueTabs(clippable, newsletterFormats.length > 0).map((t) => ({
    label: t.label,
    href: queueTabHref(brand, t.slug),
  }));
  return NextResponse.json({ tabs });
}
