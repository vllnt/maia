import { describe, expect, it } from "vitest";

import { type Observation, observedClaude, observedCodex } from "./observed.js";

type CodexEntry = { afterCommand: string[]; threads?: string[] };

const processes = (
  claude: number[],
  codex: CodexEntry[],
  complete = true,
): Observation => ({
  claude: { complete: true, processIds: new Map([["s1", [10]]]) },
  processes: {
    claude: new Set(claude),
    codex: codex.map((entry) => ({
      afterCommand: entry.afterCommand,
      threads: new Set(entry.threads ?? []),
    })),
    complete,
  },
});

describe("observed Codex status", () => {
  const id = "0199aaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
  const running = (afterCommand: string[], threads: string[] = []) =>
    observedCodex(id, processes([], [{ afterCommand, threads }]));

  it("sees a process that holds the thread's rollout file open", () => {
    expect(running([], [id])).toBe("running");
    expect(running(["--model", "x"], ["other", id])).toBe("running");
    expect(running([], ["other"])).toBe("unknown");
  });

  it("sees a process started to resume the thread", () => {
    expect(running(["resume", id])).toBe("running");
    expect(running(["exec", "resume", "--json", id, "go"])).toBe("running");
    expect(running(["resume", "--model", "gpt", id])).toBe("running");
    expect(running(["exec", "resume", "-m", "gpt", "-c", "a=b", id])).toBe(
      "running",
    );
  });

  it("ignores the ID anywhere else in the arguments", () => {
    expect(running(["exec", `summarize ${id}`])).toBe("unknown");
    expect(running(["exec", "fix", "resume", id])).toBe("unknown");
    expect(running(["resume", "other", id])).toBe("unknown");
    expect(running(["resume", "--model", id, "other"])).toBe("unknown");
    expect(running(["-m", "x", "resume", id])).toBe("unknown");
    expect(observedCodex(id)).toBe("unknown");
  });
});

describe("observed Claude status", () => {
  it("runs when a recorded process is Claude Code", () => {
    expect(observedClaude("s1", processes([10], []))).toBe("running");
  });

  it("is not running only when the whole process table was read", () => {
    expect(observedClaude("s1", processes([], []))).toBe("not-running");
    expect(observedClaude("s1", processes([], [], false))).toBe("unknown");
    expect(observedClaude("s1", processes([10], [], false))).toBe("running");
    expect(observedClaude("s1")).toBe("unknown");
  });
});
