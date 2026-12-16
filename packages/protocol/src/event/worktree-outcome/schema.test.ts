import { describe, expect, it } from "vitest";

import { findEventKind } from "../../index.js";

const DIGEST = "b".repeat(64);
const parses = (kind: string, payload: unknown) =>
  findEventKind(kind)?.payloadSchema?.safeParse(payload).success;

describe("session.setup.completed", () => {
  it("is a public kind with a small payload of identifiers", () => {
    expect(findEventKind("session.setup.completed")).toMatchObject({
      exposure: "public",
      maxPayloadBytes: 512,
      source: "session",
      version: 1,
    });
  });

  it("accepts an outcome, with the digest of the script that ran", () => {
    expect(
      parses("session.setup.completed", {
        sessionId: "session_1",
        setupDigest: DIGEST,
        state: "succeeded",
      }),
    ).toBe(true);
    expect(
      parses("session.setup.completed", {
        sessionId: "session_1",
        state: "failed",
      }),
    ).toBe(true);
  });

  it("refuses text, an unknown state and a malformed digest", () => {
    expect(
      parses("session.setup.completed", {
        reason: "exited with code 3",
        sessionId: "session_1",
        state: "failed",
      }),
    ).toBe(false);
    expect(
      parses("session.setup.completed", {
        sessionId: "session_1",
        state: "skipped",
      }),
    ).toBe(false);
    expect(
      parses("session.setup.completed", {
        sessionId: "session_1",
        setupDigest: "not-a-digest",
        state: "succeeded",
      }),
    ).toBe(false);
  });
});

describe("session.teardown.completed", () => {
  it("is a public kind at version 2, the version that carries a reason code", () => {
    expect(findEventKind("session.teardown.completed")).toMatchObject({
      exposure: "public",
      maxPayloadBytes: 512,
      source: "session",
      version: 2,
    });
  });

  it("accepts a success, and a failure or a skip with its reason code", () => {
    expect(
      parses("session.teardown.completed", {
        sessionId: "session_1",
        state: "succeeded",
        teardownDigest: DIGEST,
      }),
    ).toBe(true);
    expect(
      parses("session.teardown.completed", {
        reasonCode: "script_failed",
        sessionId: "session_1",
        state: "failed",
        teardownDigest: DIGEST,
      }),
    ).toBe(true);
    expect(
      parses("session.teardown.completed", {
        reasonCode: "unconfirmed",
        sessionId: "session_1",
        state: "skipped",
      }),
    ).toBe(true);
  });

  it("refuses a free-text reason, a failure without its code and a success with one", () => {
    expect(
      parses("session.teardown.completed", {
        reason: "The Project teardown command exited with code 3.",
        sessionId: "session_1",
        state: "failed",
      }),
    ).toBe(false);
    expect(
      parses("session.teardown.completed", {
        sessionId: "session_1",
        state: "failed",
      }),
    ).toBe(false);
    expect(
      parses("session.teardown.completed", {
        reasonCode: "timed_out",
        sessionId: "session_1",
        state: "succeeded",
      }),
    ).toBe(false);
    expect(
      parses("session.teardown.completed", {
        reasonCode: "exited with code 3",
        sessionId: "session_1",
        state: "failed",
      }),
    ).toBe(false);
  });

  it("pairs each code with its state: a failure never carries a skip's code, nor a skip a failure's", () => {
    expect(
      parses("session.teardown.completed", {
        reasonCode: "timed_out",
        sessionId: "session_1",
        state: "failed",
      }),
    ).toBe(true);
    expect(
      parses("session.teardown.completed", {
        reasonCode: "unreadable",
        sessionId: "session_1",
        state: "skipped",
      }),
    ).toBe(true);
    expect(
      parses("session.teardown.completed", {
        reasonCode: "unconfirmed",
        sessionId: "session_1",
        state: "failed",
      }),
    ).toBe(false);
    expect(
      parses("session.teardown.completed", {
        reasonCode: "timed_out",
        sessionId: "session_1",
        state: "skipped",
        teardownDigest: DIGEST,
      }),
    ).toBe(false);
  });
});
