import { describe, expect, it } from "vitest";

import { makeConfirmLatch } from "../../host";

import { confirmFlow } from "./provider";

/** A fork whose preview is ready, as the render that two presses share holds it. */
const READY = {
  attempt: 1,
  preview: {
    fork: {
      commandId: "command_one",
      expectedRevision: "4",
      inputDigest: "a".repeat(64),
      method: "session.fork.preview" as const,
      path: "context-handoff" as const,
      proof: "b".repeat(43),
      sessionId: "session_one",
      turnId: "turn_three",
      validUntil: "2999-01-01T00:00:00.000Z",
    },
  },
  request: { sessionId: "session_one" },
  view: {
    preview: {
      sessionId: "session_one",
      validUntil: "2999-01-01T00:00:00.000Z",
    },
    status: "ready" as const,
  },
};

const IGNORED = () => {
  // The test runs no program, so nothing settles.
};

describe("the fork and switch confirmation", () => {
  it("sends one confirmation for two presses before the dialog renders again", () => {
    const latch = makeConfirmLatch();
    const press = () =>
      confirmFlow({ fork: READY, latch, setFork: IGNORED, settle: IGNORED });
    expect(press()).toBeDefined();
    expect(press()).toBeUndefined();
  });

  it("confirms again once the person asks for a new offer", () => {
    const latch = makeConfirmLatch();
    const press = () =>
      confirmFlow({ fork: READY, latch, setFork: IGNORED, settle: IGNORED });
    press();
    latch.open();
    expect(press()).toBeDefined();
  });

  it("sends nothing before the offer is ready", () => {
    expect(
      confirmFlow({
        fork: { attempt: 1, view: { status: "idle" } },
        latch: makeConfirmLatch(),
        setFork: IGNORED,
        settle: IGNORED,
      }),
    ).toBeUndefined();
  });
});
