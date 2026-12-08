import { NextRequest, NextResponse } from "next/server";
import { clipTargetForPostType, defaultClipAspectFor } from "@/lib/format-kinds";
import { db } from "@/lib/db";
import { requireBrandEdit } from "@/lib/auth-guards";
import { brandOfFormat } from "@/lib/brand-access";
import {
  brands,
  descriptLayoutPacks,
  formats,
  productionItems,
  repurposeTriggers,
  formatChannels,
} from "@/lib/db/schema";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import {
  getChannelsForFormats,
  setFormatChannels,
  type FormatChannelInput,
} from "@/lib/format-channels";
import {
  computeProvenStatusForBrand,
  staleProvenStatus,
} from "@/lib/services/format-proven";
import { cascadeFormatRename } from "@/lib/services/format-rename";
import { CTA_STRATEGIES, isCtaStrategy } from "@/lib/cta-offer-brands";
import { copiedSetup } from "@/lib/formats/format-copy";
import { copySnapshot } from "@/lib/formats/format-copy-source";

async function isAncestor(candidateAncestorId: string, descendantId: string): Promise<boolean> {
  // Walk up from candidateAncestorId. Return true if we reach descendantId.
  let cursor: string | null = candidateAncestorId;
  const seen = new Set<string>();
  while (cursor) {
    if (cursor === descendantId) return true;
    if (seen.has(cursor)) return false; // safety — shouldn't happen with clean data
    seen.add(cursor);
    const [row] = await db
      .select({ parentFormatId: formats.parentFormatId })
      .from(formats)
      .where(eq(formats.id, cursor));
    cursor = row?.parentFormatId ?? null;
  }
  return false;
}

export async function GET(request: NextRequest) {
  try {
    const brand =
      request.nextUrl.searchParams.get("brand") || "starter-story";
    const allFormats = await db
      .select()
      .from(formats)
      .where(eq(formats.brand, brand))
      .orderBy(formats.name);

    // Sum views and count published posts for every format name in one
    // scan. Both columns roll up through descendants below so a pillar
    // row reflects its whole repurpose chain.
    const viewsRows = await db
      .select({
        format: productionItems.format,
        total: sql<string>`COALESCE(SUM(${productionItems.views}), 0)`,
        published: sql<string>`COALESCE(SUM(CASE WHEN ${productionItems.status} = 'Published' THEN 1 ELSE 0 END), 0)`,
      })
      .from(productionItems)
      .where(
        and(
          eq(productionItems.brand, brand),
          isNotNull(productionItems.format)
        )
      )
      .groupBy(productionItems.format);

    const viewsByName = new Map<string, number>();
    const publishedByName = new Map<string, number>();
    for (const r of viewsRows) {
      if (r.format) {
        viewsByName.set(r.format, Number(r.total) || 0);
        publishedByName.set(r.format, Number(r.published) || 0);
      }
    }

    const childrenByParent = new Map<string, string[]>();
    for (const f of allFormats) {
      if (f.parentFormatId) {
        const arr = childrenByParent.get(f.parentFormatId) ?? [];
        arr.push(f.id);
        childrenByParent.set(f.parentFormatId, arr);
      }
    }
    const byId = new Map(allFormats.map((f) => [f.id, f]));
    const rollup = new Map<string, number>();
    const rollupFor = (id: string): number => {
      const cached = rollup.get(id);
      if (cached !== undefined) return cached;
      const f = byId.get(id);
      if (!f) return 0;
      let total = viewsByName.get(f.name) ?? 0;
      for (const childId of childrenByParent.get(id) ?? []) {
        total += rollupFor(childId);
      }
      rollup.set(id, total);
      return total;
    };
    const publishedRollup = new Map<string, number>();
    const rollupPublishedFor = (id: string): number => {
      const cached = publishedRollup.get(id);
      if (cached !== undefined) return cached;
      const f = byId.get(id);
      if (!f) return 0;
      let total = publishedByName.get(f.name) ?? 0;
      for (const childId of childrenByParent.get(id) ?? []) {
        total += rollupPublishedFor(childId);
      }
      publishedRollup.set(id, total);
      return total;
    };

    const channelsByFormat = await getChannelsForFormats(allFormats.map((f) => f.id));

    const provenByName = await computeProvenStatusForBrand(brand);

    const enriched = allFormats.map((f) => {
      const provenStatus = provenByName.get(f.name) ?? staleProvenStatus();
      return {
        ...f,
        totalViews: rollupFor(f.id),
        totalPublished: rollupPublishedFor(f.id),
        accountChannels: channelsByFormat.get(f.id) ?? [],
        proven: provenStatus.isProven,
        provenStatus,
      };
    });

    return NextResponse.json(enriched);
  } catch (error) {
    console.error("Error fetching formats:", error);
    return NextResponse.json(
      { error: "Failed to fetch formats" },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const {
      name,
      accountChannels,
      brand,
      viewThreshold,
      editor,
      instructions,
      parentFormatId,
      isClippableFormat,
      labelsAsOriginal,
      clipTargetPostType,
      clipTargetPlatform,
      clipAspectRatio,
      copyFromFormatId,
    } = body as {
      name: string;
      accountChannels?: FormatChannelInput[];
      brand?: string;
      viewThreshold?: number | null;
      editor?: string | null;
      instructions?: string | null;
      parentFormatId?: string | null;
      isClippableFormat?: boolean;
      labelsAsOriginal?: boolean;
      clipTargetPostType?: string | null;
      clipTargetPlatform?: string[] | null;
      clipAspectRatio?: string | null;
      /** "Copy a proven one": the format this one copies — its clip look,
       *  design template, newsletter sections (and view threshold, unless
       *  one was set) come along. */
      copyFromFormatId?: string | null;
    };

    const resolvedBrand = brand || "starter-story";
    const guard = await requireBrandEdit(resolvedBrand);
    if (guard.response) return guard.response;

    if (parentFormatId) {
      const [parent] = await db
        .select({ brand: formats.brand })
        .from(formats)
        .where(eq(formats.id, parentFormatId));
      if (!parent) {
        return NextResponse.json({ error: "Parent format not found" }, { status: 400 });
      }
      if (parent.brand !== resolvedBrand) {
        return NextResponse.json({ error: "Parent format must be in the same brand" }, { status: 400 });
      }
    }

    let copied: ReturnType<typeof copiedSetup> = {};
    if (copyFromFormatId) {
      // Same reach as the library list: formats of enabled brands.
      const [source] = await db
        .select({
          instructions: formats.instructions,
          clipTemplate: formats.clipTemplate,
          designTemplate: formats.designTemplate,
          newsletterTemplate: formats.newsletterTemplate,
          clipAspectRatio: formats.clipAspectRatio,
          viewThreshold: formats.viewThreshold,
        })
        .from(formats)
        .innerJoin(brands, eq(brands.slug, formats.brand))
        .where(and(eq(formats.id, copyFromFormatId), eq(brands.disabled, false)));
      if (!source) {
        return NextResponse.json({ error: "The format to copy wasn't found" }, { status: 400 });
      }
      copied = {
        ...copiedSetup(source, { viewThreshold: viewThreshold || null }),
        // M3: remember the source, and what it held, so the copy's page can
        // offer "Source updated — pull changes" later.
        copiedFromFormatId: copyFromFormatId,
        copiedParts: copySnapshot(source),
      };
    }

    const [created] = await db
      .insert(formats)
      .values({
        name,
        brand: resolvedBrand,
        // Mirror written by setFormatChannels below; create with empty default
        // so the row is valid before the channels write lands.
        channels: [],
        viewThreshold: viewThreshold || null,
        editor: editor || null,
        instructions: instructions || null,
        parentFormatId: parentFormatId || null,
        isClippableFormat: isClippableFormat === true,
        labelsAsOriginal: labelsAsOriginal === true,
        clipTargetPostType: clipTargetPostType || null,
        clipTargetPlatform:
          Array.isArray(clipTargetPlatform) && clipTargetPlatform.length > 0
            ? clipTargetPlatform
            : null,
        clipAspectRatio: clipAspectRatio || null,
        ...copied,
      })
      .returning();

    if (accountChannels && accountChannels.length) {
      await setFormatChannels(created.id, accountChannels);
    }

    return NextResponse.json(created, { status: 201 });
  } catch (error) {
    // Unique index uniq_formats_brand_name_lower → a format with this name
    // already exists in the brand. Surface it cleanly so the UI can show the
    // collision instead of a generic 500.
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      (error as { code?: string }).code === "23505"
    ) {
      return NextResponse.json(
        { error: "A format with that name already exists in this brand." },
        { status: 409 }
      );
    }
    console.error("Error creating format:", error);
    return NextResponse.json(
      { error: "Failed to create format" },
      { status: 500 }
    );
  }
}

export async function PUT(request: NextRequest) {
  try {
    const body = (await request.json()) as {
      id: string;
      name?: string;
      accountChannels?: FormatChannelInput[];
      viewThreshold?: number | null;
      editor?: string | null;
      instructions?: string | null;
      parentFormatId?: string | null;
      isClippableFormat?: boolean;
      labelsAsOriginal?: boolean;
      clipTargetPostType?: string | null;
      clipTargetPlatform?: string[] | null;
      clipAspectRatio?: string | null;
      descriptLayoutPackId?: string | null;
      ctaStrategy?: string | null;
      ctaFixedUrl?: string | null;
    };
    const { id, accountChannels, parentFormatId } = body;

    if (!id) {
      return NextResponse.json({ error: "id is required" }, { status: 400 });
    }
    const guard = await requireBrandEdit(await brandOfFormat(id));
    if (guard.response) return guard.response;

    // Validate parent when the patch actually touches parentFormatId. Missing
    // key = don't touch the column (partial-patch semantics for autosave).
    if (parentFormatId) {
      if (parentFormatId === id) {
        return NextResponse.json({ error: "A format cannot be its own parent" }, { status: 400 });
      }
      const [selfRow] = await db
        .select({ brand: formats.brand })
        .from(formats)
        .where(eq(formats.id, id));
      const [parent] = await db
        .select({ brand: formats.brand })
        .from(formats)
        .where(eq(formats.id, parentFormatId));
      if (!parent) {
        return NextResponse.json({ error: "Parent format not found" }, { status: 400 });
      }
      if (selfRow && parent.brand !== selfRow.brand) {
        return NextResponse.json({ error: "Parent format must be in the same brand" }, { status: 400 });
      }
      if (await isAncestor(parentFormatId, id)) {
        return NextResponse.json({ error: "Cycle detected: parent is a descendant of this format" }, { status: 400 });
      }
    }

    // Get the old name + brand before updating so we can cascade the rename
    // (brand-scoped) to every column that links to the format by name.
    const [existing] = await db
      .select({ name: formats.name, brand: formats.brand })
      .from(formats)
      .where(eq(formats.id, id));
    if (!existing) {
      return NextResponse.json({ error: "Format not found" }, { status: 404 });
    }

    const isRename =
      body.name !== undefined && body.name !== null && existing.name !== body.name;

    // Reject a rename that collides with another format on the same brand —
    // (brand, name) is unique, so the bare UPDATE would 500 with a constraint
    // violation. A 400 with a clear message is friendlier.
    if (isRename) {
      const [clash] = await db
        .select({ id: formats.id })
        .from(formats)
        .where(and(eq(formats.brand, existing.brand), eq(formats.name, body.name!)));
      if (clash && clash.id !== id) {
        return NextResponse.json(
          { error: `A format named "${body.name}" already exists on ${existing.brand}.` },
          { status: 400 },
        );
      }
    }

    // Partial patch: only write columns the client actually sent. Missing
    // keys preserve existing values — required for the autosave UI where
    // each blur/select fires a one-field PUT.
    const updateData: Record<string, unknown> = { updatedAt: new Date() };
    if (body.name !== undefined) updateData.name = body.name;
    if (body.viewThreshold !== undefined)
      updateData.viewThreshold = body.viewThreshold || null;
    if (body.editor !== undefined) updateData.editor = body.editor || null;
    if (body.instructions !== undefined)
      updateData.instructions = body.instructions || null;
    if (parentFormatId !== undefined)
      updateData.parentFormatId = parentFormatId || null;
    if (body.isClippableFormat !== undefined)
      updateData.isClippableFormat = body.isClippableFormat;
    if (body.labelsAsOriginal !== undefined)
      updateData.labelsAsOriginal = body.labelsAsOriginal;
    if (body.clipTargetPostType !== undefined)
      updateData.clipTargetPostType = body.clipTargetPostType || null;
    if (body.clipTargetPlatform !== undefined)
      updateData.clipTargetPlatform =
        Array.isArray(body.clipTargetPlatform) &&
        body.clipTargetPlatform.length > 0
          ? body.clipTargetPlatform
          : null;
    if (body.clipAspectRatio !== undefined)
      updateData.clipAspectRatio = body.clipAspectRatio || null;
    if (body.ctaStrategy !== undefined) {
      if (body.ctaStrategy && !isCtaStrategy(body.ctaStrategy)) {
        return NextResponse.json(
          { error: `ctaStrategy must be one of ${CTA_STRATEGIES.join(", ")} or null` },
          { status: 400 },
        );
      }
      updateData.ctaStrategy = body.ctaStrategy || null;
    }
    if (body.ctaFixedUrl !== undefined) {
      const url = body.ctaFixedUrl?.trim() || null;
      if (url && !/^https?:\/\//i.test(url)) {
        return NextResponse.json(
          { error: "The fixed offer link must be a full link starting with https://" },
          { status: 400 },
        );
      }
      updateData.ctaFixedUrl = url;
    }
    if (body.descriptLayoutPackId !== undefined) {
      if (body.descriptLayoutPackId) {
        const [pack] = await db
          .select({ id: descriptLayoutPacks.id })
          .from(descriptLayoutPacks)
          .where(eq(descriptLayoutPacks.id, body.descriptLayoutPackId));
        if (!pack) {
          return NextResponse.json(
            { error: "Layout pack not found" },
            { status: 400 },
          );
        }
      }
      updateData.descriptLayoutPackId = body.descriptLayoutPackId || null;
    }

    // A rename updates formats.name AND cascades to every string reference.
    // Wrap both in one transaction so a partial failure can't leave a format
    // pointing at rows that still carry the old name (or vice-versa).
    const updated = isRename
      ? await db.transaction(async (tx) => {
          const [u] = await tx
            .update(formats)
            .set(updateData)
            .where(eq(formats.id, id))
            .returning();
          await cascadeFormatRename(tx, {
            brand: existing.brand,
            oldName: existing.name,
            newName: body.name!,
          });
          return u;
        })
      : (
          await db
            .update(formats)
            .set(updateData)
            .where(eq(formats.id, id))
            .returning()
        )[0];

    if (accountChannels !== undefined) {
      await setFormatChannels(id, accountChannels);
    }

    // A clip format's target post type / platform follow the account it
    // posts to ("Where it posts") — re-derived whenever the channel or the
    // clippable flag changes, so nobody has to keep them in step by hand.
    let result = updated;
    if (updated?.isClippableFormat && (accountChannels !== undefined || body.isClippableFormat === true)) {
      const firstPostType =
        accountChannels !== undefined
          ? accountChannels[0]?.postType ?? null
          : (
              await db
                .select({ postType: formatChannels.postType })
                .from(formatChannels)
                .where(eq(formatChannels.formatId, id))
                .limit(1)
            )[0]?.postType ?? null;
      const target = clipTargetForPostType(firstPostType);
      if (target) {
        // A new platform brings its shape (X → horizontal, Reel → vertical).
        // Same post type → the shape someone picked in the clip look stays.
        const platformChanged = target.clipTargetPostType !== updated.clipTargetPostType;
        const set =
          platformChanged && body.clipAspectRatio === undefined
            ? { ...target, clipAspectRatio: defaultClipAspectFor(target.clipTargetPostType) }
            : target;
        [result] = await db.update(formats).set(set).where(eq(formats.id, id)).returning();
      }
    }

    return NextResponse.json(result);
  } catch (error) {
    console.error("Error updating format:", error);
    return NextResponse.json(
      { error: "Failed to update format" },
      { status: 500 }
    );
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const { id } = await request.json();
    const guard = await requireBrandEdit(await brandOfFormat(id));
    if (guard.response) return guard.response;

    const [format] = await db
      .select({ name: formats.name, brand: formats.brand })
      .from(formats)
      .where(eq(formats.id, id))
      .limit(1);

    if (!format) {
      return NextResponse.json({ error: "Format not found" }, { status: 404 });
    }

    // Delete all production items for this format. repurpose_triggers rows
    // that reference these items via production_item_id cascade automatically.
    await db
      .delete(productionItems)
      .where(
        and(
          eq(productionItems.brand, format.brand),
          eq(productionItems.format, format.name)
        )
      );

    // Nullify any repurpose_triggers that still reference this format by ID
    // (from other items whose triggers point to this format as source/target).
    await db
      .update(repurposeTriggers)
      .set({ sourceFormatId: null })
      .where(eq(repurposeTriggers.sourceFormatId, id));
    await db
      .update(repurposeTriggers)
      .set({ targetFormatId: null })
      .where(eq(repurposeTriggers.targetFormatId, id));

    await db.delete(formats).where(eq(formats.id, id));
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Error deleting format:", error);
    return NextResponse.json(
      { error: "Failed to delete format" },
      { status: 500 }
    );
  }
}
