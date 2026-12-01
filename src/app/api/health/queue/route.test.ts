import { describe, expect, it, vi } from "vitest";

// S-272: this route is public, so a DB failure must not put the driver's
// error text (host names, SQL, schema) in the response body.
vi.mock("@/lib/services/queue-health", () => ({
  loadQueueHealthRows: vi.fn(async () => {
    throw new Error('relation "graphile_worker.secret_internal_table" does not exist at ec2-1-2-3-4.compute-1.amazonaws.com');
  }),
  evaluateQueueHealth: vi.fn(),
}));

const { GET } = await import("./route");

describe("GET /api/health/queue when the query fails", () => {
  it("answers 503 without the raw error text", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await GET();
    expect(res.status).toBe(503);
    const text = await res.text();
    expect(text).not.toContain("secret_internal_table");
    expect(text).not.toContain("amazonaws");
    expect(JSON.parse(text)).toEqual({ ok: false, reasons: ["health query failed (see logs)"] });
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });
});
