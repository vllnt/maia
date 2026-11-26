import assert from "node:assert/strict";
import test from "node:test";

import type {
  RoutineCreatePreviewResult,
  RoutineDisablePreviewResult,
  RoutineListResult,
  RoutinePauseResult,
  RoutineResumeResult,
  RoutineRunsResult,
  RoutineShowResult,
} from "@maiaos/sdk";

import { formatRoutineResult, isRoutineResult } from "./format.js";

const at = "2026-10-01T00:00:00.000Z";
const routineId = `routine_${"a".repeat(32)}`;
const routine: RoutineListResult["items"][number] = {
  confirmedBy: "actor_local_user",
  createdAt: at,
  id: routineId,
  name: "Triage\u0007queue",
  nextFireAt: "2026-10-01T00:15:00.000Z",
  revision: "1",
  schedule: { expression: "*/15 * * * *", timezone: "UTC" },
  schemaVersion: "maia.routine/v1",
  state: "active",
  template: {
    executor: "claude-code",
    projectId: "project_01",
    prompt: "Triage the queue.",
  },
  updatedAt: at,
};

void test("routine list text blanks control bytes and points at the next page", () => {
  const result: RoutineListResult = {
    items: [routine],
    method: "routine.list",
    nextCursor: "cursor_2",
  };
  const output = { command: result.method, result };
  assert.equal(isRoutineResult(output), true);
  assert.equal(isRoutineResult({ command: "hold.list" }), false);
  assert.equal(
    formatRoutineResult(output),
    `ROUTINE${" ".repeat(35)}STATE   NEXT FIRE${" ".repeat(17)}SCHEDULE          NAME\n${routineId}  active  2026-10-01T00:15:00.000Z  */15 * * * * UTC  Triage�queue\nnext: --after cursor_2\n`,
  );
});

void test("routine list text says so when there is none", () => {
  const result: RoutineListResult = { items: [], method: "routine.list" };
  assert.equal(
    formatRoutineResult({ command: result.method, result }),
    "No routines.\n",
  );
});

void test("routine show text lists each fire with its trigger, outcome, reason and Session", () => {
  const result: RoutineShowResult = {
    fires: [
      {
        id: `fire_${"c".repeat(32)}`,
        outcome: "failed",
        reason: "held",
        recordedAt: at,
        routineId,
        scheduledAt: "2026-10-01T00:15:00.000Z",
        triggerKind: "manual",
      },
      {
        id: `fire_${"d".repeat(32)}`,
        missed: 2,
        outcome: "started",
        recordedAt: at,
        routineId,
        scheduledAt: "2026-10-01T00:00:00.000Z",
        sessionId: "session_01",
        triggerKind: "cron",
        turnId: "turn_01",
        turnState: "completed",
      },
      {
        failure: {
          code: "provider_unavailable",
          message: "The vendor\u0007refused.",
        },
        failureReason: "runtime_failed",
        id: `fire_${"e".repeat(32)}`,
        outcome: "started",
        recordedAt: at,
        routineId,
        scheduledAt: "2026-09-30T23:45:00.000Z",
        sessionId: "session_02",
        triggerKind: "cron",
        turnId: "turn_02",
        turnState: "failed",
      },
      {
        failure: {
          code: "configuration_invalid",
          message: "Claude Code did not finish its initialization.",
        },
        id: `fire_${"f".repeat(32)}`,
        outcome: "failed",
        reason: "launch_failed",
        recordedAt: at,
        routineId,
        scheduledAt: "2026-09-30T23:30:00.000Z",
        sessionId: "session_03",
        triggerKind: "cron",
      },
    ],
    method: "routine.show",
    routine,
  };
  const text = formatRoutineResult({ command: result.method, result });
  assert.match(text, /^\S+\tactive\trevision=1\tTriage�queue\n/u);
  assert.match(text, /\nschedule\t\*\/15 \* \* \* \* UTC\n/u);
  assert.match(
    text,
    /2026-10-01T00:15:00.000Z +manual +failed +held +- +- +0 +-\n/u,
  );
  assert.match(
    text,
    /2026-10-01T00:00:00.000Z +cron +started +- +session_01 +completed +2 +-\n/u,
  );
  assert.match(
    text,
    /2026-09-30T23:45:00.000Z +cron +started +- +session_02 +failed +0 +runtime_failed \(provider_unavailable\): The vendor�refused\.\n/u,
  );
  assert.match(
    text,
    /2026-09-30T23:30:00.000Z +cron +failed +launch_failed +session_03 +- +0 +configuration_invalid: Claude Code did not finish its initialization\.\n/u,
  );
});

const showText = (item: RoutineShowResult["routine"]): string =>
  formatRoutineResult({
    command: "routine.show",
    result: { fires: [], method: "routine.show", routine: item },
  });

void test("routine show text names the Agent a routine runs, and only then", () => {
  const agentId = `agent_${"b".repeat(32)}`;
  assert.doesNotMatch(showText(routine), /\nagent\t/u);
  assert.match(
    showText({
      ...routine,
      template: { agentId, projectId: "project_01", prompt: "Triage." },
    }),
    new RegExp(`\\nproject\\tproject_01\\nagent\\t${agentId}\\nprompt\\t`, "u"),
  );
});

void test("routine show text says a routine continues, and only then", () => {
  const template = {
    agentId: `agent_${"b".repeat(32)}`,
    projectId: "project_01",
    prompt: "Triage.",
  };
  assert.doesNotMatch(showText(routine), /\nmode\t/u);
  assert.doesNotMatch(showText({ ...routine, template }), /\nmode\t/u);
  assert.match(
    showText({ ...routine, template: { ...template, mode: "continue" } }),
    /\nagent\t\S+\nmode\tcontinue\nprompt\t/u,
  );
});

void test("routine resume text ends with the next fire and pause with none", () => {
  const receipt = {
    actorId: "actor_local_user",
    aggregateRevision: "2",
    commandId: "command_01",
    createdAt: at,
    eventCursor: "4",
    method: "routine.resume",
    receiptId: "receipt_01",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: routineId, type: "routine" },
    updatedAt: at,
  } as const;
  const resumed: RoutineResumeResult = {
    delivery: "new",
    method: "routine.resume",
    receipt,
    routine: { ...routine, revision: "2" },
  };
  assert.equal(
    formatRoutineResult({ command: resumed.method, result: resumed }),
    `${routineId}\tactive\t2\treceipt_01\tnew\t2026-10-01T00:15:00.000Z\n`,
  );
  const { nextFireAt: _nextFireAt, ...held } = routine;
  const paused: RoutinePauseResult = {
    delivery: "new",
    method: "routine.pause",
    receipt: { ...receipt, method: "routine.pause" },
    routine: { ...held, revision: "3", state: "paused" },
  };
  assert.equal(
    formatRoutineResult({ command: paused.method, result: paused }),
    `${routineId}\tpaused\t3\treceipt_01\tnew\t-\n`,
  );
});

void test("routine show text says so when nothing fired", () => {
  const result: RoutineShowResult = {
    fires: [],
    method: "routine.show",
    routine,
  };
  assert.match(
    formatRoutineResult({ command: result.method, result }),
    /\nNo fires yet\.\n$/u,
  );
});

void test("routine disable and run preview text names the routine and its expiry, and blanks control bytes in the name", () => {
  const result: RoutineDisablePreviewResult = {
    actorId: "actor_local_user",
    commandId: "command_disable",
    expectedRevision: "1",
    expiresAt: "2026-10-01T00:00:30.000Z",
    inputDigest: `sha256:${"b".repeat(64)}`,
    issuedAt: at,
    method: "routine.disable.preview",
    name: routine.name,
    proof: "p".repeat(43),
    routineId,
  };
  const text = formatRoutineResult({ command: result.method, result });
  assert.equal(text, `${routineId}\t2026-10-01T00:00:30.000Z\tTriage�queue\n`);
  assert.equal(text.includes(result.proof), false);
  const run = { ...result, method: "routine.run.preview" } as const;
  assert.equal(formatRoutineResult({ command: run.method, result: run }), text);
});

const eventId = `event_${"0".repeat(25)}1`;
const eventRoutine: RoutineListResult["items"][number] = {
  ...routine,
  name: "On completion",
  schedule: { event: "session.completed" },
};
const { nextFireAt: _eventNext, ...heldEventRoutine } = eventRoutine;

void test("routine list and show text say an event routine runs on its event kind", () => {
  const list: RoutineListResult = {
    items: [heldEventRoutine],
    method: "routine.list",
  };
  assert.match(
    formatRoutineResult({ command: list.method, result: list }),
    / +- +on event session\.completed +On completion\n$/u,
  );
  assert.match(
    showText(heldEventRoutine),
    /\nschedule\ton event session\.completed\n/u,
  );
});

void test("routine list and show text name a once and an interval schedule by their instants", () => {
  const once = {
    ...routine,
    schedule: { at: "2026-10-05T09:00:00.000Z" },
  };
  const interval = {
    ...routine,
    schedule: { everyMinutes: 90, startsAt: "2026-10-01T06:00:00.000Z" },
  };
  const list: RoutineListResult = {
    items: [once, interval],
    method: "routine.list",
  };
  const text = formatRoutineResult({ command: list.method, result: list });
  assert.match(text, / once at 2026-10-05T09:00:00\.000Z +Triage/u);
  assert.match(text, / every 90 min from 2026-10-01T06:00:00\.000Z +Triage/u);
  assert.match(
    showText(once),
    /\nschedule\tonce at 2026-10-05T09:00:00\.000Z\n/u,
  );
  assert.match(
    showText(interval),
    /\nschedule\tevery 90 min from 2026-10-01T06:00:00\.000Z\n/u,
  );
});

const eventFire = {
  eventId,
  id: `fire_${"a".repeat(32)}`,
  outcome: "started",
  recordedAt: at,
  routineId,
  scheduledAt: "2026-10-01T00:30:00.000Z",
  sessionId: "session_04",
  triggerKind: "event",
  turnId: "turn_04",
  turnState: "completed",
} as const;
const cronFire = {
  id: `fire_${"b".repeat(32)}`,
  outcome: "skipped",
  reason: "overlap",
  recordedAt: at,
  routineId,
  scheduledAt: "2026-10-01T00:15:00.000Z",
  triggerKind: "cron",
} as const;

void test("routine show text names the event an event fire consumed", () => {
  const result: RoutineShowResult = {
    fires: [eventFire],
    method: "routine.show",
    routine: heldEventRoutine,
  };
  assert.match(
    formatRoutineResult({ command: result.method, result }),
    new RegExp(
      `2026-10-01T00:30:00.000Z +event:${eventId} +started +- +session_04 +completed +0 +-\\n$`,
      "u",
    ),
  );
});

void test("routine runs text leads each fire with its routine and points at the next page", () => {
  const result: RoutineRunsResult = {
    items: [eventFire, cronFire],
    method: "routine.runs",
    nextCursor: "cursor_2",
  };
  const lines = formatRoutineResult({ command: result.method, result })
    .split("\n")
    .map((line) => line.split(/ {2,}/u));
  assert.deepEqual(lines, [
    [
      "ROUTINE",
      "SCHEDULED",
      "TRIGGER",
      "OUTCOME",
      "REASON",
      "SESSION",
      "TURN",
      "MISSED",
      "CAUSE",
    ],
    [
      routineId,
      "2026-10-01T00:30:00.000Z",
      `event:${eventId}`,
      "started",
      "-",
      "session_04",
      "completed",
      "0",
      "-",
    ],
    [
      routineId,
      "2026-10-01T00:15:00.000Z",
      "cron",
      "skipped",
      "overlap",
      "-",
      "-",
      "0",
      "-",
    ],
    ["next: --after cursor_2"],
    [""],
  ]);
});

void test("routine runs text says so when nothing fired", () => {
  const result: RoutineRunsResult = { items: [], method: "routine.runs" };
  assert.equal(
    formatRoutineResult({ command: result.method, result }),
    "No fires yet.\n",
  );
});

void test("routine show and preview text name a precheck, its timeout and its confirmed digest, and only then", () => {
  const digest = `sha256:${"d".repeat(64)}`;
  const precheck = {
    command: ["/bin/sh", "scripts/precheck.sh"],
    timeoutSeconds: 30,
  };
  assert.doesNotMatch(showText(routine), /\nprecheck\t/u);
  assert.match(
    showText({ ...routine, precheck: { ...precheck, digest } }),
    new RegExp(
      `\\nproject\\tproject_01\\nprecheck\\t/bin/sh scripts/precheck\\.sh\\ttimeout=30s\\t${digest}\\nprompt\\t`,
      "u",
    ),
  );
  const preview: RoutineCreatePreviewResult = {
    actorId: "actor_local_user",
    commandId: "command_01",
    expiresAt: "2026-10-01T00:02:00.000Z",
    inputDigest: digest,
    issuedAt: at,
    method: "routine.create.preview",
    name: routine.name,
    nextFires: ["2026-10-01T00:15:00.000Z"],
    precheck,
    precheckDigest: digest,
    proof: "p".repeat(43),
    routineId,
    schedule: routine.schedule,
    template: routine.template,
  };
  assert.equal(
    formatRoutineResult({ command: preview.method, result: preview }),
    `${routineId}\t2026-10-01T00:02:00.000Z\nnext\t2026-10-01T00:15:00.000Z\nprecheck\t${digest}\n`,
  );
});

void test("routine show text names a fire the precheck skipped", () => {
  const result: RoutineShowResult = {
    fires: [
      {
        id: `fire_${"c".repeat(32)}`,
        outcome: "skipped",
        reason: "precheck_skipped",
        recordedAt: at,
        routineId,
        scheduledAt: "2026-10-01T00:15:00.000Z",
        triggerKind: "cron",
      },
    ],
    method: "routine.show",
    routine,
  };
  assert.match(
    formatRoutineResult({ command: result.method, result }),
    /\n2026-10-01T00:15:00\.000Z\s+cron\s+skipped\s+precheck_skipped\s+-/u,
  );
});
