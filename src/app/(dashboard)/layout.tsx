import { auth } from "@/lib/auth";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { Toaster } from "sonner";
import { and, eq } from "drizzle-orm";
import { DashboardNav, SectionTabs } from "@/components/dashboard/nav";
import { ScCreditsBanner } from "@/components/dashboard/sc-credits-banner";
import { DescriptCreditsBanner } from "@/components/dashboard/descript-credits-banner";
import { ScheduledAttentionBanner } from "@/components/dashboard/scheduled-attention-banner";
import { UsageTracker } from "@/components/dashboard/usage-tracker";
import { WhatsNewDialog, type WhatsNewCard } from "@/components/dashboard/whats-new-dialog";
import { AssistantPanel } from "@/components/assistant/assistant-panel";
import { db } from "@/lib/db";
import { pmfSurveyResponses, users } from "@/lib/db/schema";
import { getBrands, getDefaultBrandSlug } from "@/lib/db/brands";
import { editableBrandSlugs } from "@/lib/brand-access";
import { isFeatureEnabled } from "@/lib/feature-flags";
import { BrandAccessProvider } from "@/components/brand-access";
import { ServerTodayProvider } from "@/lib/hooks/use-today";
import { hrefFor, needsOpenedScreens, popupFor, visibleTo, type WhatsNewEntry, type WhatsNewViewer } from "@/lib/whats-new";
import { getOpenedScreens } from "@/lib/whats-new/opened";
import { PmfSurveyDialog } from "@/components/pmf/pmf-survey-dialog";
import { SURVEY_ROUND, surveyDue } from "@/lib/pmf/survey";

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await auth();
  if (!session?.user) {
    redirect("/login");
  }

  const [userRow] = session.user.id
    ? await db
        .select({
          name: users.name,
          avatarUrl: users.avatarUrl,
          role: users.role,
          deactivatedAt: users.deactivatedAt,
          whatsNewSeenAt: users.whatsNewSeenAt,
          createdAt: users.createdAt,
        })
        .from(users)
        .where(eq(users.id, session.user.id))
        .limit(1)
    : [];

  // Brands are DB-driven — fetch once per request at the layout and thread
  // through the nav + section-tabs. `avatar` maps the DB's `avatar_url`
  // column to the nav's existing prop shape.
  // Deactivated (Settings → Users) or deleted: their JWT is still valid until
  // it expires, so sign them out silently — no "deactivated" message. The API
  // refuses them too (requireSession).
  if (!userRow || userRow.deactivatedAt) {
    redirect("/api/auth/end-session");
  }

  // Which brands this user can change — drives disabled edit controls across
  // the UI (src/components/brand-access.tsx). The API enforces it regardless.
  const editableSlugs = await editableBrandSlugs(session);
  const editable = editableSlugs === "all" ? ("all" as const) : [...editableSlugs];

  const brandRows = await getBrands();
  const defaultBrand = await getDefaultBrandSlug();
  // Synthetic "All content" entry rendered to the left of every real brand.
  // Not in the DB on purpose — making it a real `brands` row would pollute
  // every brand-keyed query (accounts FK joins, format lookups, the
  // brand-priority sort, the cross-post recommender). The /all routes
  // recognize the slug as a sentinel; queries.ts drops the brand predicate
  // when `brand === "all"`.
  const allEntry = {
    slug: "all",
    label: "All",
    avatar: null,
    color: "from-slate-700 to-slate-900",
    disabled: false,
    parent: null,
  };
  // What's new: the cards this user hasn't seen pop up once; the nav menu
  // reopens the full list. Links get the default brand filled in.
  // DB role, not the sign-in JWT, so a promotion shows up without re-login.
  const viewer: WhatsNewViewer = { email: session.user.email, role: userRow?.role ?? session.user.role };
  // Cards about one screen pop up only for people who use it (`usersOf`);
  // look up what this person opened only when such a card is due.
  if (userRow && session.user.id && needsOpenedScreens(viewer, userRow.whatsNewSeenAt, userRow.createdAt)) {
    viewer.openedScreens = await getOpenedScreens(session.user.id).catch(() => undefined);
  }
  const toCard = (e: WhatsNewEntry): WhatsNewCard => ({
    id: e.id,
    shippedAt: e.shippedAt,
    kind: e.kind,
    title: e.title,
    body: e.body,
    href: hrefFor(e, defaultBrand),
  });
  const whatsNewUnseen = userRow
    ? popupFor(viewer, userRow.whatsNewSeenAt, userRow.createdAt).map(toCard)
    : [];
  const whatsNewAll = visibleTo(viewer).slice(0, 30).map(toCard);

  // The one-question product-market-fit pop-up (src/lib/pmf/survey.ts). Never
  // on the same load as a What's new pop-up: one dialog at a time.
  let pmfSurveyDue = false;
  if (session.user.id && whatsNewUnseen.length === 0) {
    const [surveyRow] = await db
      .select({
        answer: pmfSurveyResponses.answer,
        dismissedAt: pmfSurveyResponses.dismissedAt,
        dismissCount: pmfSurveyResponses.dismissCount,
      })
      .from(pmfSurveyResponses)
      .where(and(eq(pmfSurveyResponses.userId, session.user.id), eq(pmfSurveyResponses.round, SURVEY_ROUND)))
      .limit(1)
      .catch(() => []);
    pmfSurveyDue = surveyDue({
      row: surveyRow ?? null,
      email: session.user.email,
      accountCreatedAt: userRow.createdAt,
      now: new Date(),
    });
  }

  const brands = [
    allEntry,
    ...brandRows.map((b) => ({
      slug: b.slug,
      label: b.label,
      avatar: b.avatarUrl,
      color: b.color,
      disabled: b.disabled,
      parent: b.parentBrandId
        ? (brandRows.find((p) => p.id === b.parentBrandId)?.slug ?? null)
        : null,
    })),
  ];

  // The date this response is rendered on. useToday() hydrates from it, not
  // from the browser's clock at hydration time, which can be a day later
  // (GlitchTip issue 78) — see use-today.ts.
  const serverToday = new Date().toISOString().slice(0, 10);

  return (
    <ServerTodayProvider utcDate={serverToday}>
    <BrandAccessProvider editable={editable}>
    <div className="min-h-screen bg-background">
      <DashboardNav
        userEmail={session.user.email || ""}
        userName={userRow?.name ?? null}
        userAvatarUrl={userRow?.avatarUrl ?? null}
        brands={brands}
        defaultBrand={defaultBrand}
        keepSectionOnBrandSwitch={isFeatureEnabled("brandSwitchKeepsSection", session.user)}
        isAdmin={userRow.role === "admin"}
      />
      <main className="max-w-[1600px] mx-auto px-4 sm:px-6 py-4 sm:py-6">
        <div className="mb-4 sm:mb-6">
          <SectionTabs brands={brands} defaultBrand={defaultBrand} />
        </div>
        <ScCreditsBanner />
        <DescriptCreditsBanner />
        <ScheduledAttentionBanner />
        {children}
      </main>
      <Suspense fallback={null}>
        <UsageTracker />
      </Suspense>
      <WhatsNewDialog unseen={whatsNewUnseen} all={whatsNewAll} />
      <PmfSurveyDialog due={pmfSurveyDue} />
      <AssistantPanel />
      <Toaster position="bottom-right" richColors closeButton />
    </div>
    </BrandAccessProvider>
    </ServerTodayProvider>
  );
}
