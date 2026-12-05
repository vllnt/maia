import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it } from "vitest";

import type { TurnSignalReport } from "../conversation/index.js";

import { claudeSignal } from "./messages.js";
import { ClaudeTurns } from "./turns.js";

const frame = (value: object): SDKMessage => value as unknown as SDKMessage;
const parse = (json: string): object => JSON.parse(json) as object;
const system = (subtype: string, fields: object = {}) =>
  frame({ subtype, type: "system", ...fields });
const retry = (status: string) =>
  frame(
    parse(`{"error_status":${status},"subtype":"api_retry","type":"system"}`),
  );
const rateLimit = (status: string) =>
  frame(
    parse(
      `{"rate_limit_info":{"status":"${status}"},"type":"rate_limit_event"}`,
    ),
  );

const FIXTURES: readonly (readonly [
  string,
  SDKMessage,
  TurnSignalReport | undefined,
])[] = [
  [
    "compaction starts",
    system("status", { status: "compacting" }),
    { set: "compacting" },
  ],
  [
    "a request follows",
    system("status", { status: "requesting" }),
    { clear: "compacting" },
  ],
  [
    "the status empties",
    system("status", { status: JSON.parse("null") }),
    { clear: "compacting" },
  ],
  [
    "the boundary arrives",
    system("compact_boundary"),
    { clear: "compacting", compacted: true },
  ],
  ["a 429 retry", retry("429"), { set: "rate_limited" }],
  ["a 500 retry", retry("500"), undefined],
  ["a retry without a status", retry("null"), undefined],
  ["a rejected window", rateLimit("rejected"), { set: "rate_limited" }],
  ["an allowed window", rateLimit("allowed"), { clear: "rate_limited" }],
  ["a warning window", rateLimit("allowed_warning"), undefined],
  [
    "an assistant frame",
    frame({ message: { content: [] }, type: "assistant" }),
    { clear: "rate_limited" },
  ],
  [
    "an assistant error",
    frame({ error: "rate_limit", message: { content: [] }, type: "assistant" }),
    undefined,
  ],
  [
    "a stream event",
    frame({ event: { type: "message_start" }, type: "stream_event" }),
    undefined,
  ],
  [
    "an unmapped system frame",
    system("session_state_changed", { state: "running" }),
    undefined,
  ],
  [
    "an unknown status",
    system("status", { status: "thinking" }),
    { name: "status:thinking", set: "unknown" },
  ],
  [
    "an unknown window",
    rateLimit("blocked"),
    { name: "rate_limit:blocked", set: "unknown" },
  ],
];

describe("Claude signals", () => {
  it.each(FIXTURES)("maps %s", (_name, message, expected) => {
    expect(claudeSignal(message)).toEqual(expected);
  });

  it("reports a frame's signal for the running turn and for no other", () => {
    const reports: [string, TurnSignalReport][] = [];
    const turns = new ClaudeTurns(undefined, (turnId, report) => {
      reports.push([turnId, report]);
    });
    turns.observe(system("status", { status: "compacting" }));
    turns.start({ requestId: "claude.turn.1", text: "go", turnId: "turn_1" });
    turns.observe(system("status", { status: "compacting" }));
    turns.observe(system("compact_boundary"));
    turns.observe(system("session_state_changed"));
    expect(reports).toEqual([
      ["turn_1", { set: "compacting" }],
      ["turn_1", { clear: "compacting", compacted: true }],
    ]);
  });
});
