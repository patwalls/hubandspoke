import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { isAdminNow } from "@/lib/brand-access";
import { getPmfData } from "@/lib/pmf/queries";
import { PmfDashboard } from "@/components/pmf/pmf-dashboard";

export const metadata: Metadata = { title: "Analytics · Hub & Spoke" };
export const dynamic = "force-dynamic";

/**
 * /pmf — product analytics for Hub & Spoke itself: who uses it, how often,
 * which features, and how much of what gets published was made here.
 * Admin-only (it names people); linked as "Analytics" in the account menu.
 * Definitions live in src/lib/pmf/report.ts.
 */
export default async function PmfPage() {
  const session = await auth();
  if (!session?.user) redirect("/login");
  if (!(await isAdminNow(session))) notFound();
  const data = await getPmfData();
  return <PmfDashboard data={data} />;
}
