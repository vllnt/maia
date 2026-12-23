import { EXECUTOR_IDS, type RoutineFire } from "@maiaos/sdk";
import { describe, expect, it } from "vitest";

import { entryOf } from "../../testing/session-fixtures";
import {
  snapshotOf,
  usageResult,
  windowOf,
} from "../../testing/usage-fixtures";
import { agentRecordOf, FIXTURE_AT, routineOf } from "../testing/records";

import {
  agentRowOf,
  executorOf,
  lastFiresOf,
  meterOf,
  routineRowOf,
} from "./catalog";

/** Why an Agent whose home Session is `entry` waits on the person. */
const waitingOf = (entry?: Parameters<typeof agentRowOf>[1]) =>
  agentRowOf(agentRecordOf(), entry).waiting;

describe("agentRowOf", () => {
  it("lists a Project Agent with its first instruction line and its home Session", () => {
    expect(
      agentRowOf(
        agentRecordOf({ homeSessionId: "session_home" }),
        entryOf({ id: "session_home", status: "working" }),
      ),
    ).toEqual({
      about: "Triage new issues.",
      homeSessionId: "session_home",
      id: "agent_triage",
      name: "Triage",
      scope: { kind: "project", projectId: "project_one" },
      state: "working",
    });
  });

  it("reads an Agent without a home Session as idle, and one whose home waits as needs-you", () => {
    expect(agentRowOf(agentRecordOf()).state).toBe("idle");
    expect(agentRowOf(agentRecordOf()).homeSessionId).toBeUndefined();
    expect(
      agentRowOf(agentRecordOf(), entryOf({ status: "question" })).state,
    ).toBe("needs-you");
  });

  it("says why its home Session waits on the person: a question or an approval in yellow, a failure in red", () => {
    expect(waitingOf(entryOf({ status: "question" }))).toEqual({
      line: "Asked you a question",
      tone: "needs-you",
    });
    expect(waitingOf(entryOf({ status: "approval" }))).toEqual({
      line: "Approval needed",
      tone: "needs-you",
    });
    expect(
      waitingOf(
        entryOf({
          failure: {
            code: "worker_start_failed",
            message: "The harness crashed.",
          },
          state: "failed",
          status: "error",
        }),
      ),
    ).toEqual({ line: "Failed", tone: "failed" });
    expect(waitingOf(entryOf({ status: "working" }))).toBeUndefined();
    expect(waitingOf()).toBeUndefined();
  });
});

const AT_FIXTURE = { now: Date.parse(FIXTURE_AT) };

/** A fire of `routine_nightly` as `routine.runs` answers it. */
const fireOf = (
  outcome: RoutineFire["outcome"],
  scheduledAt: string,
  routineId = "routine_nightly",
): RoutineFire => ({
  id: `fire_${"b".repeat(32)}`,
  outcome,
  recordedAt: scheduledAt,
  routineId,
  scheduledAt,
  triggerKind: "cron",
});

describe("routineRowOf", () => {
  it("summarises each kind of schedule", () => {
    expect(
      routineRowOf(routineOf({ event: "session.ended" }), AT_FIXTURE).schedule,
    ).toEqual({ kind: "event", summary: "On session.ended" });
    expect(
      routineRowOf(routineOf({ at: "2026-12-01T02:00:00.000Z" }), AT_FIXTURE)
        .schedule,
    ).toEqual({ kind: "once", summary: "Once 2026-12-01 02:00" });
    expect(
      routineRowOf(
        routineOf({ everyMinutes: 30, startsAt: FIXTURE_AT }),
        AT_FIXTURE,
      ).schedule,
    ).toEqual({ kind: "interval", summary: "Every 30m" });
    expect(
      routineRowOf(
        routineOf({ everyMinutes: 120, startsAt: FIXTURE_AT }),
        AT_FIXTURE,
      ).schedule.summary,
    ).toBe("Every 2h");
    expect(
      routineRowOf(
        routineOf({ expression: "0 2 * * *", timezone: "Europe/Paris" }),
        AT_FIXTURE,
      ).schedule,
    ).toEqual({ kind: "cron", summary: "0 2 * * * (Europe/Paris)" });
  });

  it("keeps the state and the Agent a fire runs", () => {
    const row = routineRowOf(
      routineOf(
        { event: "session.ended" },
        {
          template: {
            agentId: "agent_triage",
            projectId: "project_one",
            prompt: "Check",
          },
        },
      ),
      AT_FIXTURE,
    );
    expect(row).toMatchObject({
      agentId: "agent_triage",
      id: "routine_nightly",
      name: "Nightly check",
      state: "paused",
    });
  });

  it("keeps the Project the Routine belongs to", () => {
    const row = routineRowOf(
      routineOf(
        { event: "session.ended" },
        {
          template: {
            agentId: "agent_triage",
            projectId: "project_two",
            prompt: "Check",
          },
        },
      ),
      AT_FIXTURE,
    );
    expect(row.projectId).toBe("project_two");
  });
});

describe("meterOf", () => {
  it("shows the tightest window of an account", () => {
    expect(
      meterOf(
        usageResult(
          "work",
          snapshotOf([
            windowOf({ usedPercent: 12 }),
            windowOf({ id: "five_hour", kind: "session", usedPercent: 64 }),
          ]),
        ),
      ),
    ).toEqual({
      executorId: EXECUTOR_IDS.claudeCode,
      icon: "alpha",
      id: "connection_work",
      label: "work",
      percent: 64,
    });
  });

  it("shows no percent for an account that reports no window", () => {
    expect(meterOf(usageResult("none", snapshotOf([])))).not.toHaveProperty(
      "percent",
    );
    expect(
      meterOf(
        usageResult("none", {
          ...snapshotOf([]),
          unavailable: { reason: "signed_out" },
        }),
      ),
    ).not.toHaveProperty("percent");
  });
});

describe("executorOf", () => {
  it("starts on the executor of the first account the Node lists", () => {
    expect(executorOf([usageResult("work", snapshotOf([]))])).toBe(
      EXECUTOR_IDS.claudeCode,
    );
  });

  it("leaves the executor to the Node when it lists no account", () => {
    expect(executorOf()).toBeUndefined();
    expect(executorOf([])).toBeUndefined();
  });
});

describe("next fire and last run", () => {
  it("says when an active time Routine fires next, and the newest fire's outcome and age", () => {
    const row = routineRowOf(
      routineOf(
        { everyMinutes: 30, startsAt: FIXTURE_AT },
        { nextFireAt: "2026-11-23T10:00:00.000Z", state: "active" },
      ),
      {
        last: fireOf("failed", "2026-11-23T07:00:00.000Z"),
        now: Date.parse(FIXTURE_AT),
      },
    );
    expect(row.nextRun).toBe("in 2h");
    expect(row.lastRun).toEqual({ age: "1h", status: "failed" });
  });

  it("shows neither before a first run or without a next fire", () => {
    const row = routineRowOf(routineOf({ event: "session.ended" }), AT_FIXTURE);
    expect(row.nextRun).toBeUndefined();
    expect(row.lastRun).toBeUndefined();
  });

  it("keeps each Routine's newest fire from a page listed newest first", () => {
    const newest = fireOf("started", "2026-11-23T07:30:00.000Z");
    const last = lastFiresOf([
      newest,
      fireOf("failed", "2026-11-23T07:00:00.000Z"),
      fireOf("launching", "2026-11-23T06:00:00.000Z", "routine_other"),
    ]);
    expect(last.get("routine_nightly")).toBe(newest);
    expect(last.get("routine_other")?.outcome).toBe("launching");
  });
});
