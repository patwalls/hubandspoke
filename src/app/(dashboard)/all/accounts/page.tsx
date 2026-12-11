import type { Metadata } from "next";
import { getAllBrandsSetup } from "@/lib/db/brand-setup";
import { brandSetupRow } from "@/lib/brand-setup/grid";
import { BrandSetupGrid } from "@/components/dashboard/brand-setup-grid";

export const metadata: Metadata = { title: "Brand setup · All" };
export const dynamic = "force-dynamic";

// brand-setup M2 + M4: every brand's setup on one screen — what each section
// holds and whether its accounts sync — instead of opening each brand's
// Accounts pages in turn.
export default async function AllAccountsPage() {
  const rows = (await getAllBrandsSetup()).map(brandSetupRow);
  return <BrandSetupGrid rows={rows} />;
}
