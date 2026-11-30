import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The /build product loop's prompt is behavior: the loop does what it says.
// Retro 2026-11-29: 4 laps (11-22..29) shipped nothing on "every project
// parked, no candidate" because §2 told them the outward read was the part
// to skip — so no new lead ever arrived. These pin the rule that fixed it.
const prompt = readFileSync(join(process.cwd(), ".claude/commands/build.md"), "utf8");

function section(heading: string): string {
  const start = prompt.indexOf(`\n## ${heading}`);
  expect(start, `section "${heading}" exists`).toBeGreaterThan(-1);
  const next = prompt.indexOf("\n## ", start + 1);
  return prompt.slice(start, next === -1 ? undefined : next);
}

describe("build.md: every project parked, no candidate", () => {
  it("§2 never lets the outward read be skipped when nothing is buildable", () => {
    const pick = section("2. Pick ONE");
    expect(pick).toMatch(/except when nothing is buildable and no candidate is on file/);
    expect(pick).toMatch(/step 3 starts with the outward\s+read/);
  });

  it("§1b makes the outward read mandatory in that state", () => {
    expect(section("1b. Look outward")).toMatch(/not optional/);
  });

  it("'every project parked' is never a no-op result", () => {
    expect(section("2. Pick ONE")).toMatch(/"no-op: every project parked, no candidate" are never\s+lap results/);
    expect(section("6. Report")).toMatch(/never because every project is parked/);
  });

  it("polish laps keep a candidate on file", () => {
    expect(section("0. Ambition")).toMatch(/Every polish lap leaves one written/);
  });
});
