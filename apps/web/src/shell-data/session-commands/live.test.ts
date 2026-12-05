import { describe, expect, it } from "vitest";

import { SESSION } from "../../testing/session-command-fixtures";

import { keptOf } from "./live";
import { NO_COMMANDS } from "./programs";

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

  it("lists none to run for a Session whose first read failed, and keeps a good list through a later failure", () => {
    const failed = keptOf(
      { lists: new Map() },
      { status: "ready", value: new Map([[SESSION, undefined]]) },
    );
    expect(failed.lists.get(SESSION)).toBe(NO_COMMANDS);
    const good = keptOf(failed, { status: "ready", value: LISTS });
    const again = keptOf(good, {
      status: "ready",
      value: new Map([[SESSION, undefined]]),
    });
    expect(again.lists.get(SESSION)?.executor).toBe("Claude Code");
  });
});
