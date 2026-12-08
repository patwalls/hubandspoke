// format-copy M3: a copied format remembers where it came from, and its page
// says when the source has changed since — "Source updated — pull changes",
// part by part.
//
// At copy time (POST /api/formats copyFromFormatId) the copy stores
// `copied_from_format_id` and `copied_parts`: one hash per part the source
// held (Skill, clip look, design template, newsletter sections). Later:
//   source hash ≠ stored hash  → the source changed since the copy/last pull
//   copy hash   ≠ stored hash  → this copy changed that part itself, so a
//                                pull would replace its own edits (we say so)
//   source hash = copy hash    → nothing to pull (already the same)
// "Pull" writes the source's part onto the copy; "Keep mine" only moves the
// stored hash forward, so the same change stops being offered.
//
// Hashes are over a canonical JSON (keys sorted): Postgres jsonb reorders
// object keys on the way in, so a plain JSON.stringify of what we wrote and
// of what we read back would differ for an unchanged template.
//
// Not carried: the view threshold (a number each brand tunes to its own
// audience) and every brand-bound setting M1 leaves behind.

import { createHash } from "node:crypto";
import type { formats } from "@/lib/db/schema";

type FormatRow = typeof formats.$inferSelect;

export const COPY_PARTS = ["skill", "look", "design", "newsletter"] as const;
export type CopyPart = (typeof COPY_PARTS)[number];
export type CopiedParts = Partial<Record<CopyPart, string>>;

export const COPY_PART_LABEL: Record<CopyPart, string> = {
  skill: "Skill",
  look: "clip look",
  design: "design template",
  newsletter: "newsletter sections",
};

export type PartSource = Pick<
  FormatRow,
  "instructions" | "clipTemplate" | "clipAspectRatio" | "designTemplate" | "newsletterTemplate"
>;

export function isCopyPart(x: unknown): x is CopyPart {
  return typeof x === "string" && (COPY_PARTS as readonly string[]).includes(x);
}

/** The value of one part, or null when the format has none. */
function partValue(f: PartSource, part: CopyPart): unknown {
  switch (part) {
    case "skill":
      return f.instructions?.trim() ? f.instructions.trim() : null;
    case "look":
      // A look is drawn for its shape — the two travel together.
      return f.clipTemplate ? { look: f.clipTemplate, aspect: f.clipAspectRatio ?? null } : null;
    case "design":
      return f.designTemplate ?? null;
    case "newsletter":
      return f.newsletterTemplate ?? null;
  }
}

function canonical(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
    .join(",")}}`;
}

/** Hash of one part, or null when the format has none. */
export function partHash(f: PartSource, part: CopyPart): string | null {
  const v = partValue(f, part);
  if (v == null) return null;
  return createHash("sha1").update(canonical(v)).digest("hex").slice(0, 16);
}

/** What a new copy records about its source: a hash per part it held. */
export function copySnapshot(source: PartSource): CopiedParts {
  const out: CopiedParts = {};
  for (const part of COPY_PARTS) {
    const h = partHash(source, part);
    if (h) out[part] = h;
  }
  return out;
}

export interface PartStatus {
  part: CopyPart;
  label: string;
  /** The source's part changed (or was added) since the copy / last pull,
   *  and it differs from what the copy holds now. */
  sourceChanged: boolean;
  /** The copy changed this part itself since then: pulling replaces that. */
  localChanged: boolean;
}

/** Per-part status of a copy against its source now. Only parts the source
 *  has a value for are listed (a source dropping its look offers nothing). */
export function copyStatus(copy: PartSource, source: PartSource, synced: CopiedParts | null): PartStatus[] {
  const out: PartStatus[] = [];
  for (const part of COPY_PARTS) {
    const src = partHash(source, part);
    if (!src) continue;
    const was = synced?.[part] ?? null;
    const mine = partHash(copy, part);
    out.push({
      part,
      label: COPY_PART_LABEL[part],
      sourceChanged: src !== was && src !== mine,
      localChanged: mine !== was,
    });
  }
  return out;
}

/** The columns to write on the copy for "pull" (take the source's parts) or
 *  "keep" (leave the copy as it is, stop offering this source change). */
export function pullUpdate(
  source: PartSource,
  synced: CopiedParts | null,
  parts: readonly CopyPart[],
  mode: "pull" | "keep",
  now: Date = new Date(),
): Partial<FormatRow> {
  const out: Partial<FormatRow> = {};
  const nextSynced: CopiedParts = { ...(synced ?? {}) };
  for (const part of parts) {
    const h = partHash(source, part);
    if (!h) continue; // nothing at the source to pull
    nextSynced[part] = h;
    if (mode === "keep") continue;
    switch (part) {
      case "skill":
        out.instructions = source.instructions;
        break;
      case "look":
        out.clipTemplate = source.clipTemplate;
        out.clipTemplateUpdatedAt = now;
        if (source.clipAspectRatio) out.clipAspectRatio = source.clipAspectRatio;
        break;
      case "design":
        out.designTemplate = source.designTemplate;
        out.designTemplateUpdatedAt = now;
        break;
      case "newsletter":
        out.newsletterTemplate = source.newsletterTemplate;
        break;
    }
  }
  out.copiedParts = nextSynced;
  return out;
}
