import { describe, expect, it } from "vitest";
import type Anthropic from "@anthropic-ai/sdk";
import { readTitleRequest, titleFromToolInput } from "./title-request-agent";

describe("titleFromToolInput (titles-learn M2)", () => {
  it("takes the title only when the model says the comment asks for one", () => {
    expect(titleFromToolInput({ asksForNewTitle: true, title: "How to Acquire Your First Customer" }, null)).toBe("How to Acquire Your First Customer");
    expect(titleFromToolInput({ asksForNewTitle: false, title: "Radical transparency" }, null)).toBeNull();
    expect(titleFromToolInput({ asksForNewTitle: true, title: null }, null)).toBeNull();
    expect(titleFromToolInput(undefined, null)).toBeNull();
  });

  it("asking for the title already on screen is no request", () => {
    expect(titleFromToolInput({ asksForNewTitle: true, title: "Keep  this one" }, "Keep this one")).toBeNull();
  });

  it("quotes around the whole title come off", () => {
    expect(titleFromToolInput({ asksForNewTitle: true, title: "“Don't Blow the First Sales Call”" }, null)).toBe("Don't Blow the First Sales Call");
  });
});

describe("readTitleRequest", () => {
  const fake = (impl: () => Promise<unknown>) => ({ messages: { create: impl } }) as unknown as Anthropic;

  it("fails soft on a model error", async () => {
    const res = await readTitleRequest({ comment: "x", currentTitle: null, client: fake(async () => { throw new Error("overloaded"); }) });
    expect(res).toEqual({ ok: false, failure: { reason: "llm-error", message: "overloaded" } });
  });

  it("reads the pinned tool's answer", async () => {
    const res = await readTitleRequest({
      comment: "Could we update the title to this: SOLD: $40 Million Dinosaur",
      currentTitle: "A T-Rex tooth on the dig",
      client: fake(async () => ({ content: [{ type: "tool_use", id: "t", name: "return_title_request", input: { asksForNewTitle: true, title: "SOLD: $40 Million Dinosaur" } }] })),
    });
    expect(res).toEqual({ ok: true, title: "SOLD: $40 Million Dinosaur" });
  });
});
