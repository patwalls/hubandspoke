import { NextResponse } from "next/server";
import { requireSession } from "@/lib/auth-guards";
import { getPillarWins } from "@/lib/pillar-wins/query";

// The clip queue's "clips N× usual" chip: long videos whose published clips
// beat the brand's usual clip. src/lib/pillar-wins/.
export async function GET(request: Request) {
  const guard = await requireSession();
  if (guard.response) return guard.response;
  const brand = new URL(request.url).searchParams.get("brand");
  if (!brand) return NextResponse.json({ error: "brand is required" }, { status: 400 });
  try {
    return NextResponse.json(
      { wins: await getPillarWins(brand) },
      { headers: { "Cache-Control": "private, max-age=300" } },
    );
  } catch (error) {
    console.error("Error building pillar wins:", error);
    return NextResponse.json({ error: "Failed to load pillar wins" }, { status: 500 });
  }
}
