import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/auth-guards";
import { cachedDmSuggestion } from "@/lib/services/dm-destination-suggestion";

interface RouteContext {
  params: Promise<{ id: string }>;
}

// Runs the CTA target picker on its "fast" tier (Haiku 5.5, low effort — ~1-2 s
// instead of Opus's ~9 s); keep the headroom so a slow episode search or a
// cold start doesn't 504.
export const maxDuration = 60;

/**
 * GET /api/production-items/[id]/suggested-dm-destination
 *
 * Suggests a smart Destination URL for the Attach-DM-keyword dialog: the post's
 * best CTA target (episode-first / best lead magnet) + utm_source=instagram +
 * the post's utm_campaign. Read-only — mints nothing. Fail-soft: returns
 * `{ destination: null }` on any error so the dialog just keeps its manual
 * default. Answers from dm_destination_suggestions when the post's inputs
 * haven't changed (usually warmed by the worker when the post was opened —
 * see ./warm), else picks and stores.
 */
export async function GET(_request: NextRequest, context: RouteContext) {
  const guard = await requireSession();
  if (guard.response) return guard.response;

  const { id } = await context.params;

  try {
    const destination = await cachedDmSuggestion(id);
    return NextResponse.json({ destination });
  } catch (err) {
    console.error("suggested-dm-destination failed:", err);
    return NextResponse.json({ destination: null });
  }
}
