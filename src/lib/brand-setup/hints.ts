/**
 * Brand setup at a glance (brand-setup project M1): the Accounts sidebar
 * says, beside each setup section, how much of it this brand has — so the
 * person setting a brand up sees what is left without opening every
 * section (and every brand) one by one.
 *
 * Only sections people fill in themselves get a hint: Cross posting is a
 * read-only retrospective (its rules table is Planned-removal), Statuses are
 * seeded for every brand, Goals/Boundaries have no "empty" state.
 *
 * Pure: counts in, one short hint per section out. `empty` drives the
 * muted "none yet" styling and the usage mark when someone opens a section
 * that had nothing in it.
 */

export interface BrandSetupCounts {
  /** Active social accounts on the brand. */
  accounts: number;
  /** Watermarks / logos uploaded under Brand assets. */
  brandAssets: number;
  /** Formats in the brand's library. */
  formats: number;
}

export type BrandSetupSection = "accounts" | "brand-assets" | "formats";

export interface BrandSetupHint {
  /** What the sidebar shows to the right of the label. */
  text: string;
  /** Nothing set up yet — shown muted, and opening it is marked. */
  empty: boolean;
}

export function brandSetupHints(
  counts: BrandSetupCounts,
): Record<BrandSetupSection, BrandSetupHint> {
  const hint = (n: number): BrandSetupHint =>
    n > 0 ? { text: String(n), empty: false } : { text: "none yet", empty: true };
  return {
    accounts: hint(counts.accounts),
    "brand-assets": hint(counts.brandAssets),
    formats: hint(counts.formats),
  };
}
