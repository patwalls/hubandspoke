import { NextRequest, NextResponse } from "next/server";
import { requireBrandEdit } from "@/lib/auth-guards";
import { loadPastPosts } from "@/lib/formats/load-past-posts";

// GET /api/formats/past-posts?brand=&postTypes=a,b&accountIds=x,y&format=<name>
// The posts "Build with AI → From past posts" would write the Skill from
// (format-opens-its-queue M4), so the panel can show them first. Same
// guard as the build: only people who can edit the brand's formats.
export async function GET(request: NextRequest) {
  const sp = request.nextUrl.searchParams;
  const brand = (sp.get("brand") ?? "").trim();
  if (!brand) return NextResponse.json({ error: "brand is required" }, { status: 400 });
  const guard = await requireBrandEdit(brand);
  if (guard.response) return guard.response;
  const list = (k: string) => (sp.get(k) ?? "").split(",").map((s) => s.trim()).filter(Boolean).slice(0, 10);
  try {
    const posts = await loadPastPosts({
      brand,
      postTypes: list("postTypes"),
      accountIds: list("accountIds"),
      formatName: sp.get("format"),
    });
    return NextResponse.json({ posts });
  } catch (err) {
    console.error("past-posts failed:", err);
    return NextResponse.json({ error: "Couldn't load past posts" }, { status: 500 });
  }
}
