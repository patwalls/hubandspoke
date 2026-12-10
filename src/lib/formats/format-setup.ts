/**
 * What a format has set up, as short chips for the Formats list's Setup
 * column — so a producer surveying a brand's formats reads it from the list
 * instead of opening each format's Details tab (formats-survey M2).
 *
 * Only what is SET shows as a chip; the one gap worth naming everywhere is a
 * missing Skill (every AI draft in the format reads it). A design template,
 * clip look or layout pack only matters for some formats, so its absence
 * says nothing and renders nothing.
 */
export type FormatSetupKey = "skill" | "no-skill" | "clips" | "design" | "newsletter" | "layout-pack";

export interface FormatSetupChip {
  key: FormatSetupKey;
  label: string;
  /** Tooltip: what this chip means on the format. */
  title: string;
  /** True for the gap chip ("No skill"), drawn muted with a dashed border. */
  missing?: boolean;
}

export interface FormatSetupInput {
  instructions?: string | null;
  isClippableFormat?: boolean | null;
  clipTemplate?: unknown;
  designTemplate?: unknown;
  newsletterTemplate?: unknown;
  descriptLayoutPackId?: string | null;
}

export function formatSetupChips(f: FormatSetupInput): FormatSetupChip[] {
  const chips: FormatSetupChip[] = [];
  if ((f.instructions ?? "").trim()) {
    chips.push({ key: "skill", label: "Skill", title: "Has a Skill: AI drafts in this format follow it" });
  } else {
    chips.push({
      key: "no-skill",
      label: "No skill",
      title: "No Skill yet: AI drafts in this format get no format-specific guidance",
      missing: true,
    });
  }
  if (f.isClippableFormat) {
    chips.push(
      f.clipTemplate
        ? { key: "clips", label: "Clips · look", title: "Clip ideas target this format, and it has a clip look" }
        : { key: "clips", label: "Clips", title: "Clip ideas target this format (no clip look yet)" }
    );
  }
  if (f.designTemplate) {
    chips.push({ key: "design", label: "Design", title: "Has a design template: new design posts start from it" });
  }
  if (f.newsletterTemplate) {
    chips.push({ key: "newsletter", label: "Newsletter", title: "Has a newsletter template" });
  }
  if (f.descriptLayoutPackId) {
    chips.push({ key: "layout-pack", label: "Layout pack", title: "Has a Descript layout pack" });
  }
  return chips;
}

/**
 * The start of a format's Skill for the Setup column's "Skill" chip hover —
 * a producer surveying another brand's formats reads what each Skill says
 * without opening the format (formats-survey M3). Whitespace runs collapse
 * to one line break so a long Skill fits the tooltip; cut at a word, with
 * "…" when anything was dropped. Empty Skill → null (no preview).
 */
export function skillPreview(instructions: string | null | undefined, max = 480): string | null {
  const text = (instructions ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/ ?\n\s*/g, "\n")
    .trim();
  if (!text) return null;
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const lastSpace = cut.search(/\s\S*$/);
  return `${(lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}
