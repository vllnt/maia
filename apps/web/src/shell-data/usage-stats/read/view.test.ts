import { EXECUTOR_IDS } from "@maiaos/sdk";
import { describe, expect, it } from "vitest";

import { sessionOf } from "../../../testing/session-fixtures";
import { eventsOf, historyOf, usageOf } from "../testing/events";

import { sessionUsageOf } from "./aggregate";
import { daysOfWindow, sessionStatsOf, setStatsOf, tooManyGap } from "./view";

const NOW = Date.parse("2026-11-23T12:00:00.000Z");

const usageFor = (id: string, projectId: string, complete = true) =>
  sessionUsageOf({
    complete,
    events: eventsOf(id, [
      {
        at: "2026-11-22T09:00:00.000Z",
        end: "completed",
        turnId: `${id}_a`,
        usage: usageOf(12_000, 900, {
          contextTokens: 50_000,
          contextWindow: 200_000,
        }),
      },
      { at: "2026-11-23T09:00:00.000Z", end: "completed", turnId: `${id}_b` },
    ]),
    messages: historyOf([{ role: "tool", toolName: "command" }]),
    session: sessionOf({
      executor: { connectionId: "connection_one", kind: EXECUTOR_IDS.codex },
      id,
      projectId,
    }),
  });

describe("daysOfWindow", () => {
  it("reads 7 and 30 days and nothing for every turn", () => {
    expect([
      daysOfWindow("7d"),
      daysOfWindow("30d"),
      daysOfWindow("all"),
    ]).toEqual([7, 30, undefined]);
  });
});

describe("sessionStatsOf", () => {
  const view = sessionStatsOf(usageFor("session_one", "project_one"), {
    now: NOW,
    readAt: NOW,
    window: "7d",
  });

  it("leads with tokens and says how many turns reported them", () => {
    expect(view.tiles.map(({ label }) => label)).toEqual([
      "Tokens",
      "Input",
      "Output",
      "Turns",
      "Tool steps",
    ]);
    expect(view.tiles[0]).toEqual({
      detail: "1 of 2 turns reported",
      label: "Tokens",
      value: "12.9K",
    });
    expect(view.tiles[4]?.value).toBe("1");
  });

  it("draws every day of the window and lists the turns newest first", () => {
    expect(view.days?.bars).toHaveLength(7);
    expect(view.days?.bars.at(-2)).toMatchObject({
      label: "22 Nov",
      readout: "12.9K tokens · 1 turn",
      value: 12_900,
    });
    const turns = view.breakdowns.find(({ id }) => id === "turns");
    expect(turns?.lines.map(({ cells }) => cells)).toEqual([
      ["Done", "—", "—", "—", "—"],
      ["Done", "12,000", "900", "12,900", "25%"],
    ]);
  });

  it("names no price and has no floor note when every read reached its end", () => {
    expect(view.source).toContain("no cost");
    expect(view.floor).toBeUndefined();
  });

  it("draws no chart for every turn", () => {
    expect(
      sessionStatsOf(usageFor("session_one", "project_one"), {
        now: NOW,
        readAt: NOW,
        window: "all",
      }).days,
    ).toBeUndefined();
  });
});

describe("setStatsOf", () => {
  it("breaks a set down by Session, executor, model, Project and tool, with names", () => {
    const view = setStatsOf(
      [
        usageFor("session_one", "project_one"),
        usageFor("session_two", "project_two", false),
      ],
      {
        names: { project: (id) => `P ${id}`, session: (id) => `S ${id}` },
        now: NOW,
        readAt: NOW,
        window: "30d",
      },
    );
    expect(view.breakdowns.map(({ id }) => id)).toEqual([
      "sessions",
      "executors",
      "models",
      "projects",
      "tools",
    ]);
    expect(view.breakdowns[0]?.lines.map(({ name }) => name)).toEqual([
      "S session_one",
      "S session_two",
    ]);
    expect(view.breakdowns[1]?.lines[0]).toMatchObject({
      cells: ["2", "4", "25,800"],
      name: "Codex CLI",
      share: 1,
    });
    expect(view.breakdowns[2]?.lines[0]?.name).toBe("Executor default");
    expect(view.tiles.at(-1)).toEqual({
      detail: "in the last 30 days",
      label: "Sessions",
      value: "2",
    });
    expect(view.floor).toBeDefined();
  });

  it("leaves the Project table out for one Project", () => {
    const view = setStatsOf([usageFor("session_one", "project_one")], {
      now: NOW,
      readAt: NOW,
      window: "7d",
    });
    expect(view.breakdowns.map(({ id }) => id)).not.toContain("projects");
  });
});

describe("tooManyGap", () => {
  it("says the Node gives no usage total", () => {
    expect(tooManyGap("Project", 40, 25)).toMatchObject({
      title: "No usage total for this Project yet",
    });
    expect(tooManyGap("Project", 40, 25).body).toContain(
      "more than 25 Sessions",
    );
  });
});
