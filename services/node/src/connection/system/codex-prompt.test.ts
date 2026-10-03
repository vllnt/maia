import { Option } from "effect";
import { describe, expect, it } from "vitest";

import { judgeWorkerPrompt, SENTINEL_SKILL_NAME } from "./codex-prompt.js";

const FULL = `<skills_instructions> ${SENTINEL_SKILL_NAME} <multi_agent_role>`;
const rendered = (stdout: string, exitCode = 0) =>
  Option.some({ exitCode, stdout });
const NONE = Option.none<{ exitCode: number; stdout: string }>();

describe("worker prompt judgement", () => {
  it.each([
    ["the keys drop every marker", rendered(FULL), rendered("[]"), "ok"],
    [
      "one marker survives",
      rendered(FULL),
      rendered("<multi_agent_role>"),
      "failed",
    ],
    ["Codex rejects a key", rendered(FULL), rendered("", 1), "failed"],
    [
      "Codex exits with a plain error",
      rendered(FULL),
      rendered("", 127),
      "failed",
    ],
    [
      "a signal ends the worker render (exit 137)",
      rendered(FULL),
      rendered("", 137),
      "inconclusive",
    ],
    [
      "a signal ends the worker render after it showed a marker",
      rendered(FULL),
      rendered("<multi_agent_role>", 143),
      "inconclusive",
    ],
    ["the worker render times out", rendered(FULL), NONE, "inconclusive"],
    [
      "the control render fails",
      rendered(FULL, 2),
      rendered("[]"),
      "inconclusive",
    ],
    [
      "the control render lacks a marker",
      rendered(`<skills_instructions> ${SENTINEL_SKILL_NAME}`),
      rendered("[]"),
      "inconclusive",
    ],
    ["the control render times out", NONE, rendered("[]"), "inconclusive"],
  ] as const)("reads %s", (...[, control, worker, expected]) => {
    expect(judgeWorkerPrompt(control, worker)).toBe(expected);
  });
});
