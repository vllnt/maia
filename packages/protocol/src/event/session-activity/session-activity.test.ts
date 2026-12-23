import { describe, expect, it } from "vitest";

import { findEventKind } from "../../index.js";

const FIRST: unknown = JSON.parse("null");
const status = (payload: unknown) =>
  findEventKind("session.status.changed")?.payloadSchema?.safeParse(payload)
    .success;

describe("session.status.changed", () => {
  it("is a public kind with a small payload of identifiers", () => {
    expect(findEventKind("session.status.changed")).toMatchObject({
      exposure: "public",
      maxPayloadBytes: 256,
      source: "session",
    });
  });

  it("accepts a change, with the approval ID while the Session waits on one", () => {
    expect(status({ from: FIRST, to: "starting" })).toBe(true);
    expect(status({ from: "working", to: "done" })).toBe(true);
    expect(
      status({ approvalId: "approval_1", from: "working", to: "question" }),
    ).toBe(true);
    expect(
      status({ approvalId: "approval_1", from: "working", to: "approval" }),
    ).toBe(true);
    expect(
      status({ approvalId: "approval_2", from: "question", to: "question" }),
    ).toBe(true);
  });

  it("announces a harness signal as a status change", () => {
    expect(status({ from: "working", to: "compacting" })).toBe(true);
    expect(status({ from: "compacting", to: "rate_limited" })).toBe(true);
    expect(status({ from: "rate_limited", to: "working" })).toBe(true);
    expect(status({ from: "compacting", to: "compacting" })).toBe(false);
    expect(
      status({ approvalId: "approval_1", from: "working", to: "compacting" }),
    ).toBe(false);
  });

  it("refuses an approval ID that does not match the status", () => {
    expect(status({ from: "working", to: "approval" })).toBe(false);
    expect(status({ from: "working", to: "question" })).toBe(false);
    expect(
      status({ approvalId: "approval_1", from: "working", to: "working" }),
    ).toBe(false);
  });

  it("refuses a repeat, an unknown status and any field that could carry text", () => {
    expect(status({ from: "idle", to: "idle" })).toBe(false);
    expect(status({ from: "unknown", to: "unknown" })).toBe(false);
    expect(status({ from: FIRST, to: "paused" })).toBe(false);
    expect(status({ from: FIRST, to: "thinking" })).toBe(false);
    expect(status({ from: FIRST, text: "Run rm?", to: "working" })).toBe(false);
    expect(
      status({
        from: "working",
        prompt: { approvalId: "approval_1", summary: "touch /tmp/x" },
        to: "approval",
      }),
    ).toBe(false);
  });
});
