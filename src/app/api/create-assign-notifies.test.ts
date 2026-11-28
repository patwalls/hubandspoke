/**
 * A route that creates a post with an editor picked by the caller tells that
 * editor.
 *
 * PUT /api/production-items notifies on an editor change ("assigned" bell row
 * + email). A post created with its editor already set never goes through
 * it: from 2026-11-20, when the queue started passing the editor on create,
 * 11 of 11 cross-post assignments in 9 days reached nobody, and the curator
 * followed every one with a bare @-mention by hand.
 *
 * The check is on the source: a route that inserts production_items AND reads
 * an `editorUserId` from the request body must call notifyAssignedOnCreate(
 * (or enqueueNotification( directly).
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const API = join(__dirname);
const files: string[] = [];
(function walk(dir: string) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (name.endsWith(".ts") && !name.endsWith(".test.ts")) files.push(p);
  }
})(API);

const CREATES_ITEMS = /\.insert\(productionItems\)/;
const READS_BODY_EDITOR = /body(\s+as\s+\{[^}]*\})?\)?\.editorUserId\b/;

describe("posts created with a picked editor notify that editor", () => {
  const creators = files.filter((f) => {
    const src = readFileSync(f, "utf8");
    return CREATES_ITEMS.test(src) && READS_BODY_EDITOR.test(src);
  });

  it("found the create routes that take an editor", () => {
    const rels = creators.map((f) => relative(API, f));
    expect(rels).toContain("production-items/[id]/cross-post/route.ts");
    expect(rels).toContain("production-items/[id]/repost/route.ts");
    expect(rels).toContain("production-items/[id]/repurpose/route.ts");
  });

  for (const file of creators) {
    const rel = relative(API, file);
    it(`${rel} notifies the editor it assigns`, () => {
      const src = readFileSync(file, "utf8");
      expect(/notifyAssignedOnCreate\(|enqueueNotification\(/.test(src)).toBe(true);
    });
  }
});
