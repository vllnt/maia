import { EXECUTOR_IDS } from "@maiaos/sdk";
import { describe, expect, it } from "vitest";

import { sessionOf } from "../../../testing/session-fixtures";
import { eventsOf, historyOf, usageOf } from "../testing/events";

import {
  rollUp,
  sessionUsageOf,
  toolsOf,
  turnsOf,
  windowDays,
} from "./aggregate";
import { NO_TOKENS, UNKNOWN_KEY } from "./totals";

const NOW = Date.parse("2026-11-23T12:00:00.000Z");

const codex = sessionUsageOf({
  complete: true,
  events: eventsOf("session_codex", [
    {
      at: "2026-11-21T09:00:00.000Z",
      end: "completed",
      turnId: "turn_a",
      usage: usageOf(1000, 200, { cachedInputTokens: 400, modelCallCount: 3 }),
    },
    {
      at: "2026-11-23T09:00:00.000Z",
      end: "completed",
      turnId: "turn_b",
      usage: usageOf(500, 100, { reasoningOutputTokens: 50 }),
    },
    { at: "2026-11-23T10:00:00.000Z", end: "failed", turnId: "turn_c" },
  ]),
  messages: historyOf([
    { role: "user" },
    { role: "tool", toolName: "command" },
    { role: "tool", toolName: "command" },
    { role: "tool", toolName: "file_change" },
    { role: "assistant" },
  ]),
  session: sessionOf({
    executor: {
      connectionId: "connection_gateway",
      kind: EXECUTOR_IDS.codex,
      model: "model-large",
    },
    id: "session_codex",
  }),
});

const claude = sessionUsageOf({
  complete: false,
  events: eventsOf("session_claude", [
    {
      at: "2026-11-10T09:00:00.000Z",
      end: "completed",
      turnId: "turn_old",
      usage: usageOf(9000, 1000),
    },
    { at: "2026-11-23T11:00:00.000Z", end: "completed", turnId: "turn_d" },
  ]),
  messages: historyOf([{ role: "tool", toolName: "command" }]),
  session: sessionOf({
    executor: {
      connectionId: "connection_vendor",
      kind: EXECUTOR_IDS.claudeCode,
    },
    id: "session_claude",
    projectId: "project_two",
  }),
});

describe("turnsOf", () => {
  it("keeps one entry per turn with its last outcome and reported tokens", () => {
    const events = eventsOf("s", [
      {
        at: "2026-11-23T09:00:00.000Z",
        end: "completed",
        turnId: "turn_a",
        usage: usageOf(10, 5, { contextTokens: 8, contextWindow: 200 }),
      },
      { at: "2026-11-23T09:05:00.000Z", end: "interrupted", turnId: "turn_b" },
      { at: "2026-11-23T09:06:00.000Z", end: "open", turnId: "turn_c" },
    ]);
    expect(turnsOf(events)).toEqual([
      {
        at: "2026-11-23T09:00:00.000Z",
        context: { tokens: 8, window: 200 },
        outcome: "completed",
        tokens: { ...NO_TOKENS, input: 10, output: 5, total: 15 },
        turnId: "turn_a",
      },
      {
        at: "2026-11-23T09:05:00.000Z",
        outcome: "interrupted",
        turnId: "turn_b",
      },
      { at: "2026-11-23T09:06:00.000Z", outcome: "open", turnId: "turn_c" },
    ]);
  });

  it("drops a turn that was queued and never ran", () => {
    expect(
      turnsOf(
        eventsOf("s", [
          { at: "2026-11-23T09:00:00.000Z", end: "queued", turnId: "turn_q" },
        ]),
      ),
    ).toEqual([]);
  });
});

describe("toolsOf", () => {
  it("counts tool steps by name and ignores other messages", () => {
    expect(
      toolsOf(
        historyOf([
          { role: "tool", toolName: "web_search" },
          { role: "tool" },
          { role: "tool", toolName: "web_search" },
          { role: "assistant" },
        ]),
      ),
    ).toEqual(
      new Map([
        ["web_search", 2],
        [UNKNOWN_KEY, 1],
      ]),
    );
  });
});

describe("sessionUsageOf", () => {
  it("sums the turns that reported tokens and takes the executor from the Session", () => {
    expect(codex).toMatchObject({
      complete: true,
      connectionId: "connection_gateway",
      executor: EXECUTOR_IDS.codex,
      model: "model-large",
      projectId: "project_one",
      tokens: {
        cachedInput: 400,
        input: 1500,
        modelCalls: 3,
        output: 300,
        reasoningOutput: 50,
        total: 1800,
      },
    });
    expect(codex.turns.map(({ outcome }) => outcome)).toEqual([
      "completed",
      "completed",
      "failed",
    ]);
  });

  it("leaves the executor out for a Session that names none", () => {
    const usage = sessionUsageOf({
      complete: true,
      events: [],
      messages: [],
      session: sessionOf(),
    });
    expect(usage).not.toHaveProperty("executor");
    expect(usage.tokens).toEqual(NO_TOKENS);
  });
});

describe("windowDays", () => {
  it("lists every UTC day of the window ending today", () => {
    expect(windowDays(NOW, 3)).toEqual([
      "2026-11-21",
      "2026-11-22",
      "2026-11-23",
    ]);
  });
});

describe("rollUp", () => {
  it("totals every turn and breaks the use down when no window is set", () => {
    const all = rollUp([codex, claude]);
    expect(all).toMatchObject({
      complete: false,
      failedTurns: 1,
      reportedTurns: 3,
      sessions: 2,
      toolSteps: 4,
      turns: 5,
    });
    expect(all.tokens.total).toBe(11_800);
    expect(all.byExecutor).toEqual([
      {
        key: EXECUTOR_IDS.claudeCode,
        sessions: 1,
        tokens: 10_000,
        toolSteps: 1,
        turns: 2,
      },
      {
        key: EXECUTOR_IDS.codex,
        sessions: 1,
        tokens: 1800,
        toolSteps: 3,
        turns: 3,
      },
    ]);
    expect(all.byModel.map(({ key }) => key)).toEqual([
      UNKNOWN_KEY,
      "model-large",
    ]);
    expect(all.byProject.map(({ key }) => key)).toEqual([
      "project_two",
      "project_one",
    ]);
    expect(all.byTool).toEqual([
      { key: "command", sessions: 2, tokens: 0, toolSteps: 3, turns: 0 },
      { key: "file_change", sessions: 1, tokens: 0, toolSteps: 1, turns: 0 },
    ]);
    expect(all.daily.map(({ date }) => date)).toEqual([
      "2026-11-10",
      "2026-11-21",
      "2026-11-23",
    ]);
  });

  it("counts only the window's turns and lists each of its days, empty ones too", () => {
    const week = rollUp([codex, claude], { days: 7, now: NOW });
    expect(week.tokens.total).toBe(1800);
    expect(week.turns).toBe(4);
    expect(week.reportedTurns).toBe(2);
    expect(week.daily).toHaveLength(7);
    expect(week.daily.at(-1)).toEqual({
      date: "2026-11-23",
      tokens: 600,
      turns: 3,
    });
    expect(week.daily.at(-2)).toEqual({
      date: "2026-11-22",
      tokens: 0,
      turns: 0,
    });
  });

  it("leaves out a Session with no turn in the window", () => {
    const today = rollUp([codex, claude], {
      days: 1,
      now: Date.parse("2026-11-21T12:00:00.000Z"),
    });
    expect(today.sessions).toBe(1);
    expect(today.complete).toBe(true);
    expect(today.bySession.map(({ key }) => key)).toEqual(["session_codex"]);
  });

  it("is all zero for no Sessions", () => {
    expect(rollUp([], { days: 2, now: NOW })).toMatchObject({
      complete: true,
      daily: [
        { date: "2026-11-22", tokens: 0, turns: 0 },
        { date: "2026-11-23", tokens: 0, turns: 0 },
      ],
      sessions: 0,
      tokens: NO_TOKENS,
      turns: 0,
    });
  });
});
