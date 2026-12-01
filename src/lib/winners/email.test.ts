import { describe, it, expect } from "vitest";
import { buildWinnersEmail, type EmailWinner, type WinnersEmailBrand } from "./email";

const w = (id: string, lift: number, extra: Partial<EmailWinner> = {}) => ({
  lift,
  item: {
    id,
    title: id,
    views: lift * 1_000,
    baselineMedian: 1_000,
    baselinePosts: 10,
    accountHandle: "starterstory",
    platform: "youtube",
    postType: "youtube_shorts",
    format: "Clip",
    winNote: null,
    ...extra,
  },
});
const brand = (slug: string, winners: ReturnType<typeof w>[], formats: WinnersEmailBrand["formats"] = []) => ({
  slug,
  label: slug.toUpperCase(),
  winners,
  formats,
});
const base = { firstName: "Pat", baseUrl: "https://app.test" };

describe("buildWinnersEmail", () => {
  it("sends nothing when no brand had a winner", () => {
    expect(buildWinnersEmail({ ...base, brands: [brand("a", []), brand("b", [])] })).toBeNull();
  });

  it("names the count and the biggest lift in the subject, and drops brands with no winners", () => {
    const e = buildWinnersEmail({
      ...base,
      brands: [brand("quiet", []), brand("a", [w("Small hit", 2)]), brand("b", [w("Huge hit", 12), w("Ok", 1.6)])],
    })!;
    expect(e.subject).toBe('3 posts beat their usual last week — top: 12× "Huge hit"');
    expect(e.text).not.toContain("QUIET");
    // Most winners first.
    expect(e.text.indexOf("== B ==")).toBeLessThan(e.text.indexOf("== A =="));
    expect(e.text).toContain("https://app.test/b/content/Huge hit");
    expect(e.text).toContain("(@starterstory · YouTube Short · Clip)");
  });

  it("shows why it won, likes for likes-judged posts, and the top formats", () => {
    const e = buildWinnersEmail({
      ...base,
      brands: [
        brand(
          "a",
          [w("Thread", 4, { metric: "likes", likes: 200, baselineLikesMedian: 50, winNote: { note: "Named a <price>." } })],
          [
            { format: "One", posts: 4, wins: 3, hitRate: 0.75, bestLift: 4 },
            { format: "Two", posts: 5, wins: 2, hitRate: 0.4, bestLift: 2 },
            { format: "Three", posts: 5, wins: 1, hitRate: 0.2, bestLift: 1.5 },
            { format: "Four", posts: 9, wins: 1, hitRate: 0.1, bestLift: 1.5 },
          ],
        ),
      ],
    })!;
    expect(e.text).toContain("200 likes vs usual 50");
    expect(e.text).toContain("Why: Named a <price>.");
    expect(e.html).toContain("Why: Named a &lt;price&gt;.");
    expect(e.text).toContain("One: 3 of 4 posts (best 4.0×)");
    expect(e.text).not.toContain("Four:");
  });

  describe("quiet channels", () => {
    const quiet = [
      { handle: "skillleapai", postType: "facebook_post", posts: 32, zeroLikes: 20, medianViews: 40 },
      { handle: "@other", postType: "threads", posts: 17, zeroLikes: 13, medianViews: null },
    ];

    it("lists each brand's quiet channels under its winners, with a link to the accounts page", () => {
      const e = buildWinnersEmail({ ...base, brands: [{ ...brand("a", [w("Hit", 3)]), quiet }] })!;
      expect(e.text).toContain("Mostly no likes (last 30 days):");
      expect(e.text).toMatch(/@skillleapai .+: 20 of 32 posts got none/);
      expect(e.text).toMatch(/@other .+: 13 of 17 posts got none/);
      expect(e.text).toContain("https://app.test/a/accounts");
      expect(e.html).toContain("20 of 32 posts got none");
    });

    it("keeps a brand that only has quiet channels, but quiet channels alone never send the email", () => {
      expect(buildWinnersEmail({ ...base, brands: [{ ...brand("q", []), quiet }] })).toBeNull();
      const e = buildWinnersEmail({ ...base, brands: [brand("a", [w("Hit", 3)]), { ...brand("q", []), quiet }] })!;
      expect(e.subject).toBe('1 post beat their usual last week — top: 3.0× "Hit"');
      // Brands with winners come first; the quiet-only brand still gets its section.
      expect(e.text.indexOf("== A ==")).toBeLessThan(e.text.indexOf("== Q =="));
      expect(e.text).toContain("https://app.test/q/accounts");
      expect(e.html).not.toMatch(/<h3[^>]*>Q<\/h3>\s*<table/);
    });

    it("shows at most three", () => {
      const many = Array.from({ length: 5 }, (_, i) => ({ ...quiet[0], handle: `acct${i}` }));
      const e = buildWinnersEmail({ ...base, brands: [{ ...brand("a", [w("Hit", 3)]), quiet: many }] })!;
      expect(e.text).toContain("@acct2");
      expect(e.text).not.toContain("@acct3");
    });
  });

  describe("videos still worth cutting (clips-win-by-video M4)", () => {
    const v = (id: string, title: string, ratio: number, ideasLeft: number) => ({
      pillarId: id,
      title,
      win: { clips: 3, median: ratio * 100, usual: 100, ratio },
      ideasLeft,
    });

    it("lists each brand's winning videos with ideas left, linked to their Clip ideas tab", () => {
      const e = buildWinnersEmail({
        ...base,
        brands: [{ ...brand("a", [w("Hit", 3)]), worthCutting: [v("p1", "How I built <it>", 5, 16)] }],
      })!;
      expect(e.text).toContain("Videos still worth cutting");
      expect(e.text).toContain("How I built <it> — clips 5× usual, 16 ideas left");
      expect(e.text).toContain("https://app.test/a/content/p1?tab=clip-ideas");
      expect(e.html).toContain('href="https://app.test/a/content/p1?tab=clip-ideas"');
      expect(e.html).toContain("How I built &lt;it&gt; — clips 5× usual, 16 ideas left");
    });

    it("never sends the email on its own, and shows at most three", () => {
      const four = [v("p1", "One", 9, 1), v("p2", "Two", 8, 1), v("p3", "Three", 7, 1), v("p4", "Four", 6, 1)];
      expect(buildWinnersEmail({ ...base, brands: [{ ...brand("a", []), worthCutting: four }] })).toBeNull();
      const e = buildWinnersEmail({ ...base, brands: [brand("b", [w("Hit", 3)]), { ...brand("a", []), worthCutting: four }] })!;
      expect(e.text).toContain("== A ==");
      expect(e.text).toContain("Three —");
      expect(e.text).not.toContain("Four —");
    });
  });

  it("links every email to its off switch, in both the HTML and the text", () => {
    const e = buildWinnersEmail({ ...base, brands: [brand("a", [w("Hit", 3)])] })!;
    expect(e.html).toContain('<a href="https://app.test/winners-email"');
    expect(e.html).toContain("Turn it off");
    expect(e.text).toContain("Turn this email off: https://app.test/winners-email");
  });
});
