import { describe, it, expect, vi } from "vitest";
import type Anthropic from "@anthropic-ai/sdk";
import {
  writeFormatHookForSection,
  HOOK_GENERATED_BY,
  HOOK_PROMPT_VERSION,
  type HookGenerateArgs,
} from "./clip-hook-agent";
import type { TranscriptWord, TranscriptSegment } from "./clip-anchor-utils";

// Deterministic wiring tests for the Splice v10 hook writer. These DON'T
// exercise the model's judgment (that's the gated live eval in
// clip-hook-agent.eval.test.ts) — they assert the plumbing the
// "feature stack" bug slipped through:
//   - an ineligible section never turns into a clip idea,
//   - the format's subject rule actually reaches the system prompt,
//   - a malformed eligible response can never produce a half-formed clip.
// The Anthropic client is injected (HookGenerateArgs.client) so each test
// scripts the exact tool_use the model "returns".

const ANCHOR = "we use bubble framer ghost and postgres for the whole stack";

function wordsFor(quote: string, startAt: number): TranscriptWord[] {
  return quote.split(" ").map((w, i) => ({
    word: w,
    startSec: startAt + i * 0.4,
    endSec: startAt + i * 0.4 + 0.4,
  }));
}

function segments(): TranscriptSegment[] {
  const segs: TranscriptSegment[] = [];
  for (let t = 100; t < 160; t += 10) {
    segs.push({ startSec: t, endSec: t + 10, text: `seg ${t}` });
  }
  return segs;
}

/** A scripted Anthropic client. Returns `inputs[i]` as the write_format_hook
 *  tool input on the i-th call (clamps to the last entry). Exposes the spy so
 *  tests can assert on the system prompt that was sent. */
function makeClient(inputs: unknown[]): {
  client: Anthropic;
  create: ReturnType<typeof vi.fn>;
} {
  let call = 0;
  const create = vi.fn(async () => {
    const input = inputs[Math.min(call, inputs.length - 1)];
    call++;
    return {
      id: "msg_test",
      type: "message",
      role: "assistant",
      model: "claude-haiku-5-5-test",
      stop_reason: "tool_use",
      stop_sequence: null,
      usage: { input_tokens: 50, output_tokens: 30 },
      content: [
        { type: "tool_use", id: "tool_1", name: "write_format_hook", input },
      ],
    };
  });
  return { client: { messages: { create } } as unknown as Anthropic, create };
}

function baseArgs(overrides: Partial<HookGenerateArgs> = {}): HookGenerateArgs {
  return {
    formatName: "Repackage Tech Stack With Hook",
    formatSkillSection:
      "**Eligibility.** Only eligible when the founder names the tools the product is BUILT ON (Bubble, Framer, Postgres). Not a product/app-feature demo.",
    extrasSchema: null,
    referenceHooks: [],
    section: {
      id: "sec-1",
      startSec: 100,
      endSec: 160,
      transcriptAnchorQuote: ANCHOR,
      transcriptAnchorStartSec: 105,
      topic: "Founder names the tech stack",
      summary: "The founder lists the tools the product runs on.",
      themeTags: ["tech_stack"],
      estimatedViewsBaseline: 100_000,
      transcriptExcerpt: `[01:45] ${ANCHOR}`,
    },
    transcriptWords: wordsFor(ANCHOR, 105),
    transcriptSegments: segments(),
    pillarDurationSec: 600,
    ...overrides,
  };
}

const ELIGIBLE_INPUT = {
  eligible: true,
  reason:
    "Founder enumerates Bubble, Framer, Ghost, Postgres — the actual build stack, tool by tool.",
  hook: "He built a $1.7M business on Bubble. Here's the entire tech stack:",
  angle: "The exact tools behind a $1.7M product.",
  rationale:
    "Leads with authority and promises the list. Same reveal frame as the proven tech-stack hook.",
  estimatedViews: 120_000,
  blueprintAnchorHook:
    "He built a $1.7M business on Bubble. Here's the entire tech stack:",
  transcriptAnchorQuote: ANCHOR,
};

describe("writeFormatHookForSection — wiring", () => {
  it("an ineligible section produces no hook (so the service creates no clip idea)", async () => {
    const { client, create } = makeClient([
      {
        eligible: false,
        reason:
          "This is a product/app-feature demo — the founder walks through what the app does, not the tech it's built on.",
      },
    ]);
    const { candidate } = await writeFormatHookForSection(baseArgs({ client }));

    expect(create).toHaveBeenCalledTimes(1);
    expect(candidate.eligible).toBe(false);
    expect(candidate.hook).toBeNull();
    expect(candidate.angle).toBeNull();
    expect(candidate.rationale).toBeNull();
    // Range falls back to the section's untouched bounds.
    expect(candidate.startSec).toBe(100);
    expect(candidate.endSec).toBe(160);
  });

  it("an eligible section plumbs hook/angle/rationale/anchor through with a resolved range", async () => {
    const { client } = makeClient([ELIGIBLE_INPUT]);
    const { candidate } = await writeFormatHookForSection(baseArgs({ client }));

    expect(candidate.eligible).toBe(true);
    expect(candidate.hook).toBe(ELIGIBLE_INPUT.hook);
    expect(candidate.angle).toBe(ELIGIBLE_INPUT.angle);
    expect(candidate.rationale).toBe(ELIGIBLE_INPUT.rationale);
    expect(candidate.transcriptAnchorQuote).toBe(ANCHOR);
    expect(candidate.estimatedViews).toBe(120_000);
    // Anchor resolved against the transcript and the range stays inside the
    // section bounds.
    expect(candidate.transcriptAnchorStartSec).toBeCloseTo(105, 0);
    expect(candidate.startSec).toBeGreaterThanOrEqual(100);
    expect(candidate.endSec).toBeLessThanOrEqual(160);
    expect(candidate.endSec).toBeGreaterThan(candidate.startSec);
  });

  it("accepts a blueprint anchor that differs from the reference only in typography (smart quote / em-dash)", async () => {
    // The reference library carries the ORIGINAL typography (smart apostrophe +
    // em-dash) because sanitizeHookText doesn't normalize it. Claude echoes the
    // line but "corrects" ’→' and —→-. Pre-fix this failed the verbatim match,
    // retried once, gave up ineligible — and dropped EVERY clip idea (the
    // futurepedia / hubspot-brasil regression: refs use — and ’).
    const referenceSmart =
      "Stop wasting time on irrelevant info—here’s how to laser-focus your research";
    const anchorStraight =
      "Stop wasting time on irrelevant info-here's how to laser-focus your research";
    const { client, create } = makeClient([
      { ...ELIGIBLE_INPUT, blueprintAnchorHook: anchorStraight },
    ]);
    const { candidate } = await writeFormatHookForSection(
      baseArgs({
        client,
        referenceHooks: [{ hook: referenceSmart, views: 500_000 }],
      }),
    );

    // Passes on the FIRST call — no corrective retry needed.
    expect(create).toHaveBeenCalledTimes(1);
    expect(candidate.eligible).toBe(true);
    expect(candidate.hook).toBe(ELIGIBLE_INPUT.hook);
  });

  it("sends the format's subject rule AND the strict anti-reframing language in the system prompt", async () => {
    const { client, create } = makeClient([
      { eligible: false, reason: "n/a" },
    ]);
    await writeFormatHookForSection(baseArgs({ client }));

    const systemPrompt = (create.mock.calls[0][0] as { system: string })
      .system;
    // The format's own eligibility rule reached the model...
    expect(systemPrompt).toContain("Only eligible when the founder names");
    expect(systemPrompt).toContain("from format Skill"); // not the default fallback block
    // ...and so did the v2 anti-reframing guardrail.
    expect(systemPrompt).toContain("ACTUAL SUBJECT");
    expect(systemPrompt).toMatch(/feature stack/i);
    expect(systemPrompt).toMatch(/do not relabel/i);
  });

  it("asks for a short on-screen title only when the format's editors retitle, and keeps it on the candidate", async () => {
    const { client, create } = makeClient([{ ...ELIGIBLE_INPUT, onScreenTitle: "Bubble's whole tech stack" }, { ...ELIGIBLE_INPUT, onScreenTitle: "ignored" }]);
    const titled = await writeFormatHookForSection(baseArgs({ client, writeOnScreenTitle: true }));
    const first = create.mock.calls[0][0] as { system: string; tools: Array<{ input_schema: { properties: Record<string, unknown> } }> };
    expect(first.system).toContain("ON-SCREEN TITLE");
    expect(first.tools[0].input_schema.properties).toHaveProperty("onScreenTitle");
    expect(titled.candidate.onScreenTitle).toBe("Bubble's whole tech stack");
    expect(titled.candidate.hook).toBe(ELIGIBLE_INPUT.hook);

    const plain = await writeFormatHookForSection(baseArgs({ client }));
    const second = create.mock.calls[1][0] as { system: string; tools: Array<{ input_schema: { properties: Record<string, unknown> } }> };
    expect(second.system).not.toContain("ON-SCREEN TITLE");
    expect(second.tools[0].input_schema.properties).not.toHaveProperty("onScreenTitle");
    expect(plain.candidate.onScreenTitle).toBeNull();
  });

  it("keeps up to 3 other titles with the title (titles-learn M3): tidied, no repeats, none without a title", async () => {
    const { client, create } = makeClient([
      {
        ...ELIGIBLE_INPUT,
        onScreenTitle: "Bubble's whole tech stack",
        otherTitles: ["Bubble’s Whole Tech Stack!", "  The $0 stack behind Bubble ", "x".repeat(200), "Why Bubble skipped AWS", "The $0 stack behind Bubble", "One more"],
      },
      { ...ELIGIBLE_INPUT, onScreenTitle: "x".repeat(200), otherTitles: ["A fine title"] },
    ]);
    const { candidate } = await writeFormatHookForSection(baseArgs({ client, writeOnScreenTitle: true }));
    const call = create.mock.calls[0][0] as { system: string; tools: Array<{ input_schema: { properties: Record<string, unknown> } }> };
    expect(call.tools[0].input_schema.properties).toHaveProperty("otherTitles");
    expect(call.system).toContain("otherTitles");
    expect(candidate.otherTitles).toEqual(["The $0 stack behind Bubble", "Why Bubble skipped AWS", "One more"]);

    // The title fell out, so there's nothing for the others to stand beside
    // — the generator stores options only next to a title.
    const second = await writeFormatHookForSection(baseArgs({ client, writeOnScreenTitle: true }));
    expect(second.candidate.onScreenTitle).toBeNull();
  });

  it("an overlong title never costs the hook", async () => {
    const { client } = makeClient([{ ...ELIGIBLE_INPUT, onScreenTitle: "x".repeat(200) }]);
    const { candidate } = await writeFormatHookForSection(baseArgs({ client, writeOnScreenTitle: true }));
    expect(candidate.eligible).toBe(true);
    expect(candidate.onScreenTitle).toBeNull();
  });

  it("tells the writer how editors rewrote this format's hooks, and says nothing when there are none", async () => {
    const { client, create } = makeClient([{ eligible: false, reason: "n/a" }, { eligible: false, reason: "n/a" }]);
    await writeFormatHookForSection(
      baseArgs({ client, editorRewrites: [{ ai: "Instead of building, he spent most of his week on the sales floor", shipped: "We started cold calling ourselves." }] }),
    );
    const withPairs = (create.mock.calls[0][0] as { system: string }).system;
    expect(withPairs).toContain("HOW EDITORS REWRITE THIS FORMAT'S HOOKS");
    expect(withPairs).toContain('Editor shipped: "We started cold calling ourselves."');
    await writeFormatHookForSection(baseArgs({ client }));
    const without = (create.mock.calls[1][0] as { system: string }).system;
    expect(without).not.toContain("HOW EDITORS REWRITE");
  });

  it("tells the writer how editors trim this format's clip windows, and says nothing when they don't", async () => {
    const { client, create } = makeClient([{ eligible: false, reason: "n/a" }, { eligible: false, reason: "n/a" }]);
    await writeFormatHookForSection(
      baseArgs({ client, editorTrims: { clips: 20, headCut: 9, medianHeadSec: 21, tailCut: 2, medianTailSec: 5 } }),
    );
    const withTrims = (create.mock.calls[0][0] as { system: string }).system;
    expect(withTrims).toContain("HOW EDITORS TRIM THIS FORMAT'S CLIPS");
    expect(withTrims).toContain("tightStartSec up to ~21s later");
    expect(withTrims).not.toContain("tightEndSec up to");
    await writeFormatHookForSection(baseArgs({ client, editorTrims: null }));
    const without = (create.mock.calls[1][0] as { system: string }).system;
    expect(without).not.toContain("HOW EDITORS TRIM");
  });

  it("anchors estimatedViews on the format's real numbers on the account, and says nothing without a record", async () => {
    const { client, create } = makeClient([{ eligible: false, reason: "n/a" }, { eligible: false, reason: "n/a" }]);
    await writeFormatHookForSection(
      baseArgs({ client, formatOdds: { brand: "ss", format: "Tech Stack", platform: "Instagram Reel", clips: 20, beat: 7, typicalViews: 8400, p25: 3100, p75: 21000, usualViews: 12000 } }),
    );
    const withOdds = (create.mock.calls[0][0] as { system: string }).system;
    expect(withOdds).toContain("REAL OUTCOMES");
    expect(withOdds).toContain("median 8,400 views, middle half 3,100–21,000");
    expect(withOdds).toContain("anchor on its median");
    await writeFormatHookForSection(baseArgs({ client, formatOdds: null }));
    const without = (create.mock.calls[1][0] as { system: string }).system;
    expect(without).not.toContain("REAL OUTCOMES —");
  });

  it("falls back to the default block (no subject Skill) but keeps the strict eligibility rule", async () => {
    const { client, create } = makeClient([
      { eligible: false, reason: "n/a" },
    ]);
    await writeFormatHookForSection(
      baseArgs({ client, formatSkillSection: null }),
    );

    const systemPrompt = (create.mock.calls[0][0] as { system: string })
      .system;
    expect(systemPrompt).toContain("default Reels-style fallback");
    // The anti-reframing rule lives in the shared base prompt, so even a
    // format with no Clip Idea Generation section still gets it.
    expect(systemPrompt).toContain("ACTUAL SUBJECT");
    expect(systemPrompt).toMatch(/feature stack/i);
  });

  it("never emits a half-formed clip: a malformed eligible response retries, then gives up as ineligible", async () => {
    // eligible:true but missing hook/angle/rationale — invalid both times.
    const malformed = { eligible: true, reason: "looks like a fit" };
    const { client, create } = makeClient([malformed, malformed]);
    const { candidate } = await writeFormatHookForSection(baseArgs({ client }));

    expect(create).toHaveBeenCalledTimes(2); // initial + one corrective retry
    expect(candidate.eligible).toBe(false);
    expect(candidate.hook).toBeNull();
    expect(candidate.reason).toMatch(/agent error/i);
    // The drought watch reads this flag off clip_idea_runs to tell a broken
    // run from an honest "no fit".
    expect(candidate.agentError).toBe(true);
  });

  it("a clean eligible:false is a judgment, not an agent error (2026-11-19 drought false alarm)", async () => {
    const { client } = makeClient([
      { eligible: false, reason: "No tools or working practices are named in this section." },
    ]);
    const { candidate } = await writeFormatHookForSection(baseArgs({ client }));
    expect(candidate.eligible).toBe(false);
    expect(candidate.agentError).toBeFalsy();
  });

  describe("a section whose stored anchor is under 8 words", () => {
    // Pass 1 (clip-section-agent) keeps a short anchor when it still resolves
    // in the transcript. The 2026-11-02 drought: the $400K iOS app video's
    // tech-stack section was anchored on "We use Superwall for our paywalls."
    // (6 words); the writer copied it as told, validation rejected it as
    // "shorter than 8 words" on both tries, and the format got 0 ideas.
    const SHORT = "We use Superwall for our paywalls.";
    function shortArgs(client: Anthropic): HookGenerateArgs {
      const base = baseArgs({ client });
      return {
        ...base,
        section: {
          ...base.section,
          transcriptAnchorQuote: SHORT,
          transcriptExcerpt: `[01:50] ${SHORT}`,
        },
        transcriptWords: wordsFor(SHORT, 110),
      };
    }

    it("accepts the section's own anchor echoed verbatim, on the first call", async () => {
      const { client, create } = makeClient([
        { ...ELIGIBLE_INPUT, transcriptAnchorQuote: SHORT },
      ]);
      const { candidate } = await writeFormatHookForSection(shortArgs(client));

      expect(create).toHaveBeenCalledTimes(1);
      expect(candidate.eligible).toBe(true);
      expect(candidate.hook).toBe(ELIGIBLE_INPUT.hook);
      expect(candidate.transcriptAnchorQuote).toBe(SHORT);
      expect(candidate.transcriptAnchorStartSec).toBeCloseTo(110, 0);
    });

    it("falls back to the section's anchor when the writer's own quote is short or missing", async () => {
      for (const transcriptAnchorQuote of ["for our paywalls", undefined]) {
        const { client, create } = makeClient([
          { ...ELIGIBLE_INPUT, transcriptAnchorQuote },
        ]);
        const { candidate } = await writeFormatHookForSection(shortArgs(client));

        expect(create).toHaveBeenCalledTimes(1);
        expect(candidate.eligible).toBe(true);
        expect(candidate.transcriptAnchorQuote).toBe(SHORT);
      }
    });

    it("uses the full section range when the writer's narrowed cut leaves the anchor out", async () => {
      const { client } = makeClient([
        { ...ELIGIBLE_INPUT, transcriptAnchorQuote: SHORT, tightStartSec: 125, tightEndSec: 160 },
      ]);
      const { candidate } = await writeFormatHookForSection(shortArgs(client));

      expect(candidate.eligible).toBe(true);
      expect(candidate.startSec).toBeLessThanOrEqual(110);
      expect(candidate.endSec).toBeGreaterThan(110);
    });
  });

  it("still rejects a writer anchor that isn't in the transcript when the section's anchor can't be used either", async () => {
    const { client } = makeClient([
      { ...ELIGIBLE_INPUT, transcriptAnchorQuote: "an invented line the founder never actually said on camera" },
    ]);
    const base = baseArgs({ client });
    const { candidate } = await writeFormatHookForSection({
      ...base,
      section: { ...base.section, transcriptAnchorQuote: "also never said by anyone at all here" },
    });
    expect(candidate.eligible).toBe(false);
    expect(candidate.reason).toMatch(/agent error/i);
  });

  it("is attributed to the prompt version that writes other titles (hook-v9; v8 own titles, v7 endings, v6 titles, v5 real outcomes)", () => {
    expect(HOOK_PROMPT_VERSION).toBe(9);
    expect(HOOK_GENERATED_BY).toMatch(/:hook-v9$/);
  });
});
