import { MAX_TURN_INPUT_BYTES } from "@maiaos/sdk";
import { describe, expect, it } from "vitest";

import { sessionOf } from "../../testing/session-fixtures";

import {
  CLOSED_PLACEHOLDER,
  composerStateOf,
  IDLE_PLACEHOLDER,
  modeFor,
  placeholderFor,
  sendProblem,
} from "./send-mode";

describe("composerStateOf", () => {
  it("is idle for a Session with no turn running", () => {
    expect(composerStateOf(sessionOf({ state: "idle" }), false)).toBe("idle");
  });

  it("is running while a turn runs", () => {
    expect(composerStateOf(sessionOf({ state: "running" }), true)).toBe(
      "running",
    );
  });

  it.each(["failed", "stopped", "stopping"] as const)(
    "is closed for a %s Session, even with a turn the page last saw",
    (state) => {
      expect(composerStateOf(sessionOf({ state }), true)).toBe("closed");
    },
  );

  it("is closed once the worktree is archived or removed", () => {
    const worktree = {
      baseRef: "main",
      baseRevision: "a".repeat(40),
      branch: "maia/one",
      setup: "none",
    } as const;
    expect(
      composerStateOf(
        sessionOf({ worktree: { ...worktree, state: "archived" } }),
        false,
      ),
    ).toBe("closed");
    expect(
      composerStateOf(
        sessionOf({ worktree: { ...worktree, state: "active" } }),
        false,
      ),
    ).toBe("idle");
  });
});

describe("placeholderFor", () => {
  it("invites a task when nothing runs, whatever mode was chosen", () => {
    expect(placeholderFor("idle", "queue")).toBe(IDLE_PLACEHOLDER);
    expect(placeholderFor("idle", "steer")).toBe(IDLE_PLACEHOLDER);
  });

  it("says a message queues behind the running turn", () => {
    expect(placeholderFor("running", "queue")).toBe(
      "A turn is running. Your message queues behind it.",
    );
  });

  it("says a message steers the running turn live", () => {
    expect(placeholderFor("running", "steer")).toBe(
      "A turn is running. Your message steers it live.",
    );
  });

  it("says a stopped Session takes no messages", () => {
    expect(placeholderFor("closed", "queue")).toBe(CLOSED_PLACEHOLDER);
  });
});

describe("modeFor", () => {
  it("only steers a running turn", () => {
    expect(modeFor("running", "steer")).toBe("steer");
    expect(modeFor("idle", "steer")).toBe("queue");
    expect(modeFor("closed", "steer")).toBe("queue");
  });
});

describe("sendProblem", () => {
  it("accepts a message", () => {
    expect(sendProblem("Fix the build")).toBeUndefined();
  });

  it("asks for words when there are none", () => {
    expect(sendProblem("  \n")).toBe("Write a message first.");
  });

  it("names the limit when the message is too long", () => {
    expect(sendProblem("a".repeat(MAX_TURN_INPUT_BYTES + 1))).toContain(
      String(MAX_TURN_INPUT_BYTES),
    );
    expect(sendProblem("a".repeat(MAX_TURN_INPUT_BYTES))).toBeUndefined();
  });
});
