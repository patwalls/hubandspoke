import { describe, it, expect } from "vitest";
import { createTestProductionItem, createTestTranscript } from "@/test/factories";
import { loadDraftSubstrate } from "./run";

// A post made from an uploaded finished clip is captioned from what's said
// IN the clip; every other derivative keeps drafting from its pillar.
describe("loadDraftSubstrate for an uploaded finished clip", () => {
  async function setup(createdVia: string) {
    const pillar = await createTestProductionItem({ postType: "youtube_long" });
    await createTestTranscript({ productionItemId: pillar.id, segments: [{ startSec: 0, endSec: 5, text: "the whole long pillar episode" }] });
    const post = await createTestProductionItem({ status: "Assigned", postType: "instagram_reel", sourceType: "repurposed", pillarContentItemId: pillar.id, createdVia });
    return { pillar, post };
  }

  it("uses the clip's own transcript", async () => {
    const { post } = await setup("new-menu:upload");
    await createTestTranscript({ productionItemId: post.id, segments: [{ startSec: 0, endSec: 5, text: "just the words in the clip" }] });
    const s = await loadDraftSubstrate(post);
    expect(s?.kind === "transcript" && s.segmentsMarkdown).toContain("just the words in the clip");
  });

  it("falls back to the pillar when the clip has no transcript", async () => {
    const { post } = await setup("new-menu:upload");
    const s = await loadDraftSubstrate(post);
    expect(s?.kind === "transcript" && s.segmentsMarkdown).toContain("the whole long pillar episode");
  });

  it("any other derivative still drafts from its pillar, even with a transcript of its own", async () => {
    const { post } = await setup("new-menu");
    await createTestTranscript({ productionItemId: post.id, segments: [{ startSec: 0, endSec: 5, text: "just the words in the clip" }] });
    const s = await loadDraftSubstrate(post);
    expect(s?.kind === "transcript" && s.segmentsMarkdown).toContain("the whole long pillar episode");
  });
});
