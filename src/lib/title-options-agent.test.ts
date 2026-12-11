import { describe, expect, it, vi } from "vitest";
import type Anthropic from "@anthropic-ai/sdk";
import { writeTitleOptions } from "./title-options-agent";

const fake = (impl: () => Promise<unknown>) => {
  const create = vi.fn(impl);
  return { client: { messages: { create } } as unknown as Anthropic, create };
};
const tool = (titles: unknown) => async () => ({ content: [{ type: "tool_use", id: "t", name: "return_titles", input: { titles } }] });

describe("writeTitleOptions (titles-learn M3)", () => {
  it("returns 3 tidy titles, none the current one", async () => {
    const { client } = fake(tool(["The hike that started a fossil business", "This $500 Hike Started a Fossil Business", "SOLD: $40 Million Dinosaur", "Fossils Pay Better Than You Think", "extra"]));
    const res = await writeTitleOptions({ sectionText: "words", currentTitle: "The hike that started a fossil business", hook: "h", pairs: [], client });
    expect(res).toEqual({ ok: true, titles: ["This $500 Hike Started a Fossil Business", "SOLD: $40 Million Dinosaur", "Fossils Pay Better Than You Think"] });
  });

  it("shows the format's title pairs, and only those", async () => {
    const { client, create } = fake(tool(["One title here"]));
    await writeTitleOptions({
      sectionText: "the clip's words",
      currentTitle: "A T-Rex tooth on the dig",
      hook: "h",
      pairs: [
        { ai: "What it costs to sell a dinosaur", shipped: "The Business of $4M T-Rex Bones, explained", kind: "title" },
        { ai: "A long narrator hook", shipped: "A trimmed hook" },
      ],
      client,
    });
    const user = ((create.mock.calls[0] as unknown[])[0] as { messages: Array<{ content: string }> }).messages[0].content;
    expect(user).toContain(`"What it costs to sell a dinosaur" → "The Business of $4M T-Rex Bones, explained"`);
    expect(user).not.toContain("A trimmed hook");
    expect(user).toContain("the clip's words");
  });

  it("fails soft: no titles, or a model error", async () => {
    expect(await writeTitleOptions({ sectionText: "", currentTitle: "Same", hook: "h", pairs: [], client: fake(tool(["Same"])).client })).toEqual({ ok: false, failure: { reason: "llm-empty" } });
    const err = await writeTitleOptions({ sectionText: "", currentTitle: "x", hook: "h", pairs: [], client: fake(async () => { throw new Error("529"); }).client });
    expect(err).toEqual({ ok: false, failure: { reason: "llm-error", message: "529" } });
  });
});
