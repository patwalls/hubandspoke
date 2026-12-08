// "Copy a proven one" (Add format → Start from) copies a format another
// brand already runs. It used to carry only the name and the Skill, so every
// copied format had its clip look / design template rebuilt by hand — or
// never got one (prod, 120 d: 7 copied Skills, 0 copied looks or designs;
// people flipped through the source brand's format pages to rebuild them).
// This is the rest of the setup that comes along with the Skill.
//
// Brand-bound settings stay behind: accounts / channels (another brand's
// accounts), the pillar (another brand's format tree), the CTA link, the
// Descript layout pack, and the editor rules (learned from the source
// brand's own drafts, rewritten weekly by a cron).

import type { formats } from "@/lib/db/schema";

type FormatRow = typeof formats.$inferSelect;

export type CopySource = Pick<
  FormatRow,
  "clipTemplate" | "designTemplate" | "newsletterTemplate" | "clipAspectRatio" | "viewThreshold"
>;

/** The columns a new format takes from the format it was copied from.
 *  `chosen` = what the person set in the dialog; their choices win. */
export function copiedSetup(
  source: CopySource,
  chosen: { viewThreshold?: number | null },
  now: Date = new Date(),
): Partial<FormatRow> {
  const out: Partial<FormatRow> = {};
  if (source.clipTemplate) {
    out.clipTemplate = source.clipTemplate;
    out.clipTemplateUpdatedAt = now;
    // The look was built for its own shape — keep the two together.
    if (source.clipAspectRatio) out.clipAspectRatio = source.clipAspectRatio;
  }
  if (source.designTemplate) {
    out.designTemplate = source.designTemplate;
    out.designTemplateUpdatedAt = now;
  }
  if (source.newsletterTemplate) out.newsletterTemplate = source.newsletterTemplate;
  if (chosen.viewThreshold == null && source.viewThreshold != null) {
    out.viewThreshold = source.viewThreshold;
  }
  return out;
}

/** What a copy brings, in words, for the picked row in the dialog:
 *  "Copies its Skill, clip look and view threshold." */
export function copyBringsLine(f: {
  instructions?: string | null;
  hasClipLook?: boolean;
  hasDesignTemplate?: boolean;
  hasNewsletterTemplate?: boolean;
  viewThreshold?: number | null;
}): string | null {
  const parts: string[] = [];
  if (f.instructions?.trim()) parts.push("Skill");
  if (f.hasClipLook) parts.push("clip look");
  if (f.hasDesignTemplate) parts.push("design template");
  if (f.hasNewsletterTemplate) parts.push("newsletter sections");
  if (f.viewThreshold != null) parts.push("view threshold");
  if (parts.length === 0) return null;
  const list =
    parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
  return `Copies its ${list}.`;
}

export interface BrandOption {
  slug: string;
  label: string;
  disabled?: boolean | null;
}

/** Brands a format can be copied INTO from `fromBrand`'s format page:
 *  enabled, not the brand it already lives in, and one the person can edit
 *  (`editable` = "all" or their assigned slugs — the API 403s the rest). */
export function copyTargetBrands(
  all: BrandOption[],
  fromBrand: string,
  editable: "all" | readonly string[],
): BrandOption[] {
  return all.filter(
    (b) => !b.disabled && b.slug !== fromBrand && (editable === "all" || editable.includes(b.slug)),
  );
}
