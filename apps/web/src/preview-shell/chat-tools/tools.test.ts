import { describe, expect, it } from "vitest";

import { type CommandRun, type CommandTools, harnessToolsOf } from "./tools";

const ignore = () => {
  // No press is under test.
};

const LIST = { entries: [], executor: "Codex CLI" };

/** The chat's commands with a list for `session_a` alone, and `run` over the composer. */
const commandsWith = (run: CommandRun, listsFailed = false): CommandTools => ({
  askAgain: ignore,
  cancel: ignore,
  confirm: ignore,
  lists: new Map([["session_a", LIST]]),
  listsFailed,
  retry: ignore,
  run,
  start: ignore,
  watch: () => ignore,
});

const ON_A = { line: "/compact", sessionId: "session_a" } as const;

describe("harnessToolsOf", () => {
  it("shows a run on its own Session alone, and tells the others it is on its way", () => {
    const commands = commandsWith({ ...ON_A, status: "previewing" });
    expect(harnessToolsOf(commands, "session_a")).toMatchObject({
      busyElsewhere: false,
      run: { status: "previewing" },
    });
    expect(harnessToolsOf(commands, "session_b")).toMatchObject({
      busyElsewhere: true,
      run: { status: "idle" },
    });
  });

  it.each(["ready", "done", "expired", "unanswered"] as const)(
    "tells no other Session once the run is %s, no longer on its way",
    (status) => {
      const run: CommandRun =
        status === "ready"
          ? { ...ON_A, does: "It compacts.", status }
          : { ...ON_A, status };
      expect(harnessToolsOf(commandsWith(run), "session_b").busyElsewhere).toBe(
        false,
      );
    },
  );

  it("says a Session with no list yet could not be checked while the last read failed", () => {
    const failed = commandsWith({ status: "idle" }, true);
    expect(harnessToolsOf(failed, "session_b").listFailed).toBe(true);
    expect(harnessToolsOf(failed, "session_a")).toMatchObject({ list: LIST });
    expect(harnessToolsOf(failed, "session_a")).not.toHaveProperty(
      "listFailed",
    );
  });
});
