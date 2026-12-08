import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { requireBrandEdit, requireSession } from "@/lib/auth-guards";
import { brandOfFormat } from "@/lib/brand-access";
import { db } from "@/lib/db";
import { brands, formats } from "@/lib/db/schema";
import { copyStatus, isCopyPart, pullUpdate, type CopiedParts } from "@/lib/formats/format-copy-source";

// format-copy M3: where a copied format came from, and what changed at the
// source since (GET); take those changes, or keep this copy's (POST).
// Logic: src/lib/formats/format-copy-source.ts.

interface RouteContext {
  params: Promise<{ id: string }>;
}

const partCols = {
  instructions: formats.instructions,
  clipTemplate: formats.clipTemplate,
  clipAspectRatio: formats.clipAspectRatio,
  designTemplate: formats.designTemplate,
  newsletterTemplate: formats.newsletterTemplate,
};

async function loadPair(id: string) {
  const [copy] = await db
    .select({ ...partCols, brand: formats.brand, copiedFromFormatId: formats.copiedFromFormatId, copiedParts: formats.copiedParts })
    .from(formats)
    .where(eq(formats.id, id))
    .limit(1);
  if (!copy) return { copy: null, source: null };
  if (!copy.copiedFromFormatId) return { copy, source: null };
  const [source] = await db
    .select({ ...partCols, id: formats.id, name: formats.name, brand: formats.brand, brandLabel: brands.label })
    .from(formats)
    .innerJoin(brands, eq(brands.slug, formats.brand))
    .where(eq(formats.id, copy.copiedFromFormatId))
    .limit(1);
  return { copy, source: source ?? null };
}

/** `{ source: null }` for a format that isn't a copy (or whose source is
 *  gone); else the source's name/brand and the per-part status. */
export async function GET(_request: NextRequest, context: RouteContext) {
  const guard = await requireSession();
  if (guard.response) return guard.response;
  const { id } = await context.params;
  const { copy, source } = await loadPair(id);
  if (!copy) return NextResponse.json({ error: "Format not found" }, { status: 404 });
  if (!source) return NextResponse.json({ source: null, parts: [] });
  return NextResponse.json({
    source: { id: source.id, name: source.name, brand: source.brand, brandLabel: source.brandLabel },
    parts: copyStatus(copy, source, copy.copiedParts as CopiedParts | null),
  });
}

/** Body `{ parts: CopyPart[], mode?: "pull" | "keep" }`. "pull" writes the
 *  source's parts onto this copy; "keep" leaves the copy as it is and stops
 *  offering those source changes. */
export async function POST(request: NextRequest, context: RouteContext) {
  const { id } = await context.params;
  const guard = await requireBrandEdit(await brandOfFormat(id));
  if (guard.response) return guard.response;
  const body = (await request.json().catch(() => ({}))) as { parts?: unknown; mode?: unknown };
  const parts = Array.isArray(body.parts) ? body.parts.filter(isCopyPart) : [];
  const mode = body.mode === "keep" ? "keep" : "pull";
  if (parts.length === 0) return NextResponse.json({ error: "No parts to pull" }, { status: 400 });
  const { copy, source } = await loadPair(id);
  if (!copy) return NextResponse.json({ error: "Format not found" }, { status: 404 });
  if (!source) return NextResponse.json({ error: "This format has no source to pull from" }, { status: 400 });
  const update = pullUpdate(source, copy.copiedParts as CopiedParts | null, parts, mode);
  await db.update(formats).set({ ...update, updatedAt: new Date() }).where(eq(formats.id, id));
  return NextResponse.json({ ok: true, parts: copyStatus({ ...copy, ...update }, source, update.copiedParts ?? null) });
}
