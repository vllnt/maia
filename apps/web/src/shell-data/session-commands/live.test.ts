import { describe, expect, it } from "vitest";

import { SESSION } from "../../testing/session-command-fixtures";

import { keptOf } from "./live";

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

  it("keeps the same lists for a read again that changes no command, and new ones when one changed", () => {
    const kept = keptOf(
      { lists: new Map() },
      { status: "ready", value: LISTS },
    );
    const again = keptOf(kept, {
      status: "ready",
      value: new Map([[SESSION, { entries: [], executor: "Claude Code" }]]),
    });
    expect(again).not.toBe(kept);
    expect(again.lists).toBe(kept.lists);
    const changed = keptOf(again, {
      status: "ready",
      value: new Map([[SESSION, { entries: [], executor: "Codex CLI" }]]),
    });
    expect(changed.lists).not.toBe(kept.lists);
    expect(changed.lists.get(SESSION)?.executor).toBe("Codex CLI");
  });
});
