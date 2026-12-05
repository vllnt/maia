import { describe, expect, it } from "vitest";

import { SESSION, VALID_UNTIL } from "../../testing/session-command-fixtures";

import { type Asked, keptOf, runOf } from "./live";
import type { CommandPreview } from "./map";

const ASKED: Asked = {
  name: "compact",
  sessionId: SESSION,
  text: "keep tests",
};

const offer = (kind: CommandPreview["class"]): CommandPreview => ({
  class: kind,
  command: "compact",
  commandId: "command_preview",
  expectedRevision: "9",
  inputDigest: "a".repeat(64),
  method: "session.command.preview",
  proof: "b".repeat(43),
  sessionId: SESSION,
  validUntil: VALID_UNTIL,
});

const IDLE = { status: "idle" } as const;
const RUNNING = { status: "running" } as const;
const AT = { line: "/compact keep tests", sessionId: SESSION };

describe("runOf", () => {
  it("shows nothing before an ask, or once both steps are idle", () => {
    expect(runOf(undefined, RUNNING, IDLE)).toEqual(IDLE);
    expect(runOf(ASKED, IDLE, IDLE)).toEqual(IDLE);
  });

  it("asks, then waits for Run on a mutating command with what it does", () => {
    expect(runOf(ASKED, RUNNING, IDLE)).toEqual({
      ...AT,
      status: "previewing",
    });
    expect(
      runOf(ASKED, { status: "done", value: offer("mutating") }, IDLE),
    ).toEqual({
      ...AT,
      does: expect.stringMatching(/summarizes the conversation/u),
      status: "ready",
    });
  });

  it("follows the preview's class: one that reads shows confirming at once", () => {
    expect(
      runOf(ASKED, { status: "done", value: offer("read-only") }, IDLE),
    ).toEqual({ ...AT, status: "confirming" });
  });

  it("says each answer to the confirmation over the preview's", () => {
    const ready = { status: "done", value: offer("mutating") } as const;
    expect(runOf(ASKED, ready, RUNNING)).toEqual({
      ...AT,
      status: "confirming",
    });
    expect(runOf(ASKED, ready, { status: "done", value: "sent" })).toEqual({
      ...AT,
      status: "done",
    });
    expect(runOf(ASKED, ready, { status: "done", value: "expired" })).toEqual({
      ...AT,
      status: "expired",
    });
    expect(runOf(ASKED, ready, { status: "failed", text: "No." })).toEqual({
      ...AT,
      status: "failed",
      text: "No.",
    });
    expect(runOf(ASKED, { status: "failed", text: "No." }, IDLE)).toEqual({
      ...AT,
      status: "failed",
      text: "No.",
    });
  });
});

const LISTS = new Map([[SESSION, { entries: [], executor: "Claude Code" }]]);

describe("keptOf", () => {
  it("keeps the last good lists through any state but a ready read", () => {
    const kept = keptOf(
      { lists: new Map() },
      { status: "ready", value: LISTS },
    );
    expect(kept.lists.get(SESSION)?.executor).toBe("Claude Code");
    expect(keptOf(kept, { status: "loading" })).toBe(kept);
    expect(keptOf(kept, { fault: "offline", status: "failed" })).toBe(kept);
    expect(keptOf(kept, { status: "ready", value: LISTS })).toBe(kept);
  });

  it("keeps a Session's list when a newer read leaves it out", () => {
    const kept = keptOf(
      { lists: new Map() },
      { status: "ready", value: LISTS },
    );
    const other = new Map([
      ["session_two", { entries: [], executor: "Codex CLI" }],
    ]);
    const next = keptOf(kept, { status: "ready", value: other });
    expect([...next.lists.keys()]).toEqual([SESSION, "session_two"]);
  });
});
