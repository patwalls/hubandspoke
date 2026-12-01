import { test, expect, type Page } from "@playwright/test";

// brands-at-a-glance M2: a brand dashboard offers "Compare every brand's week"
// only once this browser has opened 3+ different brand dashboards inside an
// hour; the link opens /all with "Brands this week" already expanded. The e2e
// DB has one brand, so the two earlier brand opens are seeded into the same
// localStorage list the dashboard keeps.

async function dismissWhatsNew(page: Page) {
  const popup = page.getByRole("dialog", { name: "What's new" });
  if (await popup.isVisible()) {
    await popup.getByRole("button", { name: "Got it" }).click();
    await expect(popup).toBeHidden();
  }
}

test("a single brand dashboard stays as it was — no compare link", async ({ page }) => {
  await page.goto("/starter-story");
  await page.waitForLoadState("networkidle");
  await dismissWhatsNew(page);
  await expect(page.getByRole("heading", { name: "Content Command Center" })).toBeVisible();
  await expect(page.getByTestId("compare-brands-link")).toHaveCount(0);
});

test("the third brand dashboard in an hour offers /all, opened", async ({ page }) => {
  await page.addInitScript(() => {
    if (sessionStorage.getItem("e2e-seeded")) return;
    sessionStorage.setItem("e2e-seeded", "1");
    const now = Date.now();
    localStorage.setItem(
      "hs:brand-visits",
      JSON.stringify([
        { slug: "matg", at: now - 4 * 60 * 1000 },
        { slug: "futurepedia", at: now - 2 * 60 * 1000 },
      ]),
    );
    localStorage.setItem("hs:brand-pace-open", "0");
  });
  const marks: string[] = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/api/usage") && r.method() === "POST") {
      const m = (r.postDataJSON() as { mark?: string } | null)?.mark;
      if (m) marks.push(m);
    }
  });

  await page.goto("/starter-story");
  await page.waitForLoadState("networkidle");
  await dismissWhatsNew(page);
  const link = page.getByTestId("compare-brands-link");
  await expect(link).toBeVisible();
  await expect(link).toHaveText(/Compare every brand.s week/);
  await expect.poll(() => marks).toContain("dashboard:compare-brands:shown");
  if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT, fullPage: true });

  await link.click();
  await expect(page).toHaveURL(/\/all$/);
  await expect.poll(() => marks).toContain("dashboard:compare-brands:open");
  await expect(page.getByTestId("brand-pace-strip")).toBeVisible();
  await expect(page.getByTestId("brand-pace-row").first()).toBeVisible();
  // /all is where the link leads — it never shows the link itself.
  await expect(page.getByTestId("compare-brands-link")).toHaveCount(0);
});

// Bug (2026-12-01): MATG has its own dashboard component, which drew its own
// header without the compare link — and the link is what records a brand
// visit. So a scan through three brands that included MATG counted two and
// the link never showed (27% of 40 days' 3-brand hours). These open real
// brand dashboards instead of seeding the visit list, so a dashboard that
// stops recording shows up here.
const EXTRA_BRANDS = [
  { slug: "matg", label: "MATG" },
  { slug: "futurepedia", label: "Futurepedia" },
];

test.describe("every brand dashboard counts toward the scan", () => {
  test.beforeAll(async ({ request }) => {
    for (const b of EXTRA_BRANDS) {
      const res = await request.post("/api/brands", { data: b });
      // 409 = already there (a retry's second beforeAll) — re-enable it.
      if (res.status() === 409) {
        await request.patch(`/api/brands/${b.slug}`, { data: { disabled: false } });
        continue;
      }
      expect(res.ok(), `create brand ${b.slug}: ${res.status()}`).toBeTruthy();
    }
  });

  test.afterAll(async ({ request }) => {
    for (const b of EXTRA_BRANDS) {
      await request.patch(`/api/brands/${b.slug}`, { data: { disabled: true } });
    }
  });

  async function openDashboard(page: Page, slug: string) {
    await page.goto(`/${slug}`);
    await page.waitForLoadState("networkidle");
    await dismissWhatsNew(page);
    await expect(page.getByRole("heading", { name: "Content Command Center" })).toBeVisible();
  }

  test("a scan through MATG still offers the link on the third brand", async ({ page }) => {
    await openDashboard(page, "futurepedia");
    await openDashboard(page, "matg");
    await expect(page.getByTestId("compare-brands-link")).toHaveCount(0);
    await openDashboard(page, "starter-story");
    await expect(page.getByTestId("compare-brands-link")).toBeVisible();
  });

  test("the MATG dashboard offers the link when it is the third brand", async ({ page }) => {
    await openDashboard(page, "starter-story");
    await openDashboard(page, "futurepedia");
    await openDashboard(page, "matg");
    await expect(page.getByTestId("compare-brands-link")).toBeVisible();
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT, fullPage: true });
  });
});
