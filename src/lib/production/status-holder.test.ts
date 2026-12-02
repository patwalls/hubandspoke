import { describe, expect, it } from "vitest";
import { pickStatusHolder } from "./status-holder";

const kate = { id: "k", name: "Kate Sinitsa" };
const sam = { id: "s", name: "Sam Lee" };

describe("pickStatusHolder", () => {
  it("names the editor of an Assigned post", () => {
    const h = pickStatusHolder({ status: "Assigned", editor: kate, movers: [], viewerId: "x" });
    expect(h).toMatchObject({ status: "Assigned", personId: "k", label: "Kate", isYou: false });
    expect(h?.title).toBe("With Kate: the editor on this post");
  });

  it("says 'you' when the reader holds it", () => {
    const h = pickStatusHolder({ status: "Assigned", editor: kate, movers: [], viewerId: "k" });
    expect(h).toMatchObject({ label: "you", isYou: true });
  });

  it("names the one person who moves the brand's Review posts on", () => {
    const h = pickStatusHolder({
      status: "Review",
      editor: kate,
      movers: [{ ...sam, n: 9 }, { ...kate, n: 1 }],
      viewerId: null,
    });
    expect(h).toMatchObject({ label: "Sam" });
    expect(h?.title).toBe("With Sam: moved 9 of 10 of this brand's Review posts on in 30 days");
  });

  it("stays quiet when the step is shared or too rare to call", () => {
    const shared = [{ ...sam, n: 6 }, { ...kate, n: 4 }];
    expect(pickStatusHolder({ status: "Ready To Publish", editor: null, movers: shared, viewerId: null })).toBeNull();
    const rare = [{ ...sam, n: 2 }];
    expect(pickStatusHolder({ status: "Review", editor: null, movers: rare, viewerId: null })).toBeNull();
    expect(pickStatusHolder({ status: "Review", editor: kate, movers: [], viewerId: null })).toBeNull();
  });

  it("says nothing for statuses with no next step or no editor", () => {
    const movers = [{ ...sam, n: 9 }];
    for (const status of ["Published", "Idea", "Killed", "Scheduled", "On Hold", ""]) {
      expect(pickStatusHolder({ status, editor: kate, movers, viewerId: null })).toBeNull();
    }
    expect(pickStatusHolder({ status: "Assigned", editor: null, movers, viewerId: null })).toBeNull();
    expect(pickStatusHolder({ status: "Assigned", editor: { id: "n", name: " " }, movers, viewerId: null })).toBeNull();
  });
});
