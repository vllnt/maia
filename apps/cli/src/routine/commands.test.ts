import assert from "node:assert/strict";
import test from "node:test";

import { MaiaClientError, type MaiaTransport } from "@maiaos/sdk";
import { Effect } from "effect";

import { type CliDependencies, type CliIo, makeCli } from "../index.js";
import type { CliNodeResult } from "../local-node/index.js";
import {
  NO_REMOTE_NODES,
  type ScriptedAnswer,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../testing/scripted-node.js";

import type { RoutineResult } from "./output/index.js";

const at = "2026-10-01T00:00:00.000Z";
const routineId = `routine_${"a".repeat(32)}`;
const actorId = "actor_local_user";
const routine = {
  confirmedBy: actorId,
  createdAt: at,
  id: routineId,
  name: "Quarter hour",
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
} as const;
const fire = {
  id: `fire_${"c".repeat(32)}`,
  outcome: "skipped",
  reason: "overlap",
  recordedAt: at,
  routineId,
  scheduledAt: "2026-10-01T00:15:00.000Z",
  triggerKind: "cron",
} as const;
const eventFire = {
  eventId: `event_${"0".repeat(25)}1`,
  id: `fire_${"d".repeat(32)}`,
  outcome: "started",
  recordedAt: at,
  routineId,
  scheduledAt: "2026-10-01T00:30:00.000Z",
  sessionId: "session_01",
  triggerKind: "event",
  turnId: "turn_01",
} as const;
const createInput = {
  commandId: "command_create",
  name: routine.name,
  schedule: routine.schedule,
  template: routine.template,
} as const;
const confirmation = {
  inputDigest: `sha256:${"b".repeat(64)}`,
  proof: "p".repeat(43),
};
const issued = {
  ...confirmation,
  actorId,
  expiresAt: "2026-10-01T00:00:30.000Z",
  issuedAt: at,
};
const transitionInput = {
  commandId: "command_pause",
  expectedRevision: "1",
  routineId,
} as const;
const receipt = {
  actorId,
  aggregateRevision: "2",
  commandId: transitionInput.commandId,
  createdAt: at,
  eventCursor: "4",
  method: "routine.pause",
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: routineId, type: "routine" },
  updatedAt: at,
} as const;
const paused = {
  delivery: "new",
  method: "routine.pause",
  receipt,
  routine: { ...routine, revision: "2", state: "paused" },
} as const;

/** A routine created paused has no next fire. */
const { nextFireAt: _nextFireAt, ...createdPaused } = {
  ...routine,
  state: "paused",
} as const;

const transitionArguments = [
  routineId,
  "--expected-revision",
  "1",
  "--command-id",
  transitionInput.commandId,
] as const;

const transitionCase = (action: "pause" | "resume") => ({
  action: [action, ...transitionArguments],
  input: transitionInput,
  operation: `${action}Routine`,
  result: { ...paused, method: `routine.${action}` },
});

/** Running previews first; the confirmation records a launching manual fire the Node's next tick launches. */
const runPreview = {
  ...transitionInput,
  ...issued,
  method: "routine.run.preview",
  name: routine.name,
} as const;
const manualFire = {
  id: `fire_${"f".repeat(32)}`,
  outcome: "launching",
  recordedAt: at,
  routineId,
  scheduledAt: at,
  triggerKind: "manual",
} as const;
const ran = {
  delivery: "new",
  fire: manualFire,
  method: "routine.run.confirm",
  receipt: {
    ...receipt,
    aggregateRevision: "1",
    method: "routine.run.confirm",
    target: { id: manualFire.id, type: "routine_fire" },
  },
} as const;
const ranText = `${manualFire.id}\tlaunching\t${routineId}\treceipt_01\tnew\n`;

/** Disabling previews first: the Node names the routine, then a confirmation spends the proof. */
const disablePreview = {
  ...transitionInput,
  ...issued,
  method: "routine.disable.preview",
  name: routine.name,
} as const;
const disabled = {
  delivery: "new",
  method: "routine.disable.confirm",
  receipt: { ...receipt, method: "routine.disable.confirm" },
  routine: { ...createdPaused, revision: "2", state: "disabled" },
} as const;
const disableConfirmation = { ...transitionInput, ...confirmation } as const;

const cases = [
  {
    action: [
      "list",
      "--project",
      "project_01",
      "--state",
      "active",
      "--limit",
      "5",
      "--after",
      "cursor_1",
    ],
    input: {
      afterCursor: "cursor_1",
      limit: 5,
      projectId: "project_01",
      state: "active",
    },
    operation: "listRoutines",
    result: { items: [routine], method: "routine.list" },
  },
  {
    action: ["show", routineId],
    input: { routineId },
    operation: "showRoutine",
    result: { fires: [fire], method: "routine.show", routine },
  },
  {
    action: ["create", "--input-stdin", "--dry-run"],
    input: createInput,
    operation: "previewRoutineCreate",
    result: {
      ...createInput,
      ...issued,
      method: "routine.create.preview",
      nextFires: [routine.nextFireAt],
      routineId,
    },
  },
  {
    action: ["create", "--confirm-stdin"],
    input: { ...createInput, ...confirmation },
    operation: "confirmRoutineCreate",
    result: {
      actorId,
      commandId: createInput.commandId,
      delivery: "new",
      inputDigest: confirmation.inputDigest,
      method: "routine.create.confirm",
      receipt: { ...receipt, method: "routine.create.confirm" },
      routine,
    },
  },
  {
    action: ["create", "--input-stdin", "--dry-run"],
    input: { ...createInput, paused: true },
    operation: "previewRoutineCreate",
    result: {
      ...createInput,
      ...issued,
      method: "routine.create.preview",
      nextFires: [routine.nextFireAt],
      paused: true,
      routineId,
    },
  },
  {
    action: ["create", "--confirm-stdin"],
    input: { ...createInput, ...confirmation, paused: true },
    operation: "confirmRoutineCreate",
    result: {
      actorId,
      commandId: createInput.commandId,
      delivery: "new",
      inputDigest: confirmation.inputDigest,
      method: "routine.create.confirm",
      receipt: { ...receipt, method: "routine.create.confirm" },
      routine: createdPaused,
    },
  },
  transitionCase("pause"),
  transitionCase("resume"),
  {
    action: ["disable", ...transitionArguments, "--dry-run"],
    input: transitionInput,
    operation: "previewRoutineDisable",
    result: disablePreview,
  },
  {
    action: ["disable", "--confirm-stdin"],
    input: disableConfirmation,
    operation: "confirmRoutineDisable",
    result: disabled,
  },
  {
    action: ["run", ...transitionArguments, "--dry-run"],
    input: transitionInput,
    operation: "previewRoutineRun",
    result: runPreview,
  },
  {
    action: ["run", "--confirm-stdin"],
    input: disableConfirmation,
    operation: "confirmRoutineRun",
    result: ran,
  },
  {
    action: ["runs", routineId, "--limit", "5", "--after", "cursor_1"],
    input: { afterCursor: "cursor_1", limit: 5, routineId },
    operation: "listRoutineRuns",
    result: { items: [fire], method: "routine.runs", nextCursor: "cursor_2" },
  },
  {
    action: ["runs"],
    input: { limit: 20 },
    operation: "listRoutineRuns",
    result: { items: [fire, eventFire], method: "routine.runs" },
  },
] as const;

/** Standard input is `input` as JSON; with an `answer`, a person at the terminal gives it to each question. */
const capture = (input?: unknown, answer?: string) => {
  const asked: string[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    ...(answer === undefined
      ? {}
      : {
          interactive: true,
          prompt: (question: string) =>
            Effect.sync(() => {
              asked.push(question);
              return answer;
            }),
        }),
    stderr: (text) => {
      stderr.push(text);
    },
    stdin: (request) =>
      Effect.sync(() => {
        assert.ok(
          [
            '{"label":"preview","maxBytes":65536,"maxChunks":256}',
            '{"label":"routine input","maxBytes":8192,"maxChunks":32}',
          ].includes(JSON.stringify(request)),
        );
        return JSON.stringify(input);
      }),
    stdout: (text) => {
      stdout.push(text);
    },
  };
  return { asked, io, stderr, stdout };
};

/** A previewed leaf needs both of its operations wired; the one a case does not call must never run. */
const unused = () => Effect.die(new Error("This operation must not run."));

const dependencies = (
  operation: string,
  run: (input: unknown) => Effect.Effect<CliNodeResult<RoutineResult>>,
) =>
  ({
    ...(operation.endsWith("RoutineDisable")
      ? { confirmRoutineDisable: unused, previewRoutineDisable: unused }
      : {}),
    ...(operation.endsWith("RoutineRun")
      ? { confirmRoutineRun: unused, previewRoutineRun: unused }
      : {}),
    [operation]: run,
  }) as Partial<CliDependencies> as CliDependencies;

cases.forEach((entry) => {
  void test(`routine ${entry.action[0]} maps exactly one operation and preserves JSON`, () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const output = capture(entry.input);
        const calls: unknown[] = [];
        const cli = makeCli(
          dependencies(entry.operation, (input) =>
            Effect.sync(() => {
              calls.push(input);
              return { ok: true, value: entry.result as RoutineResult };
            }),
          ),
        );
        assert.equal(
          yield* cli(
            ["--json", "routine", ...entry.action],
            "0.0.0",
            output.io,
          ),
          0,
        );
        assert.deepEqual(calls, [entry.input]);
        assert.deepEqual(JSON.parse(output.stdout.join("")), {
          ok: true,
          result: { command: entry.result.method, result: entry.result },
        });
        assert.deepEqual(output.stderr, []);
      }),
    ));
});

void test("routine text output names the routine and never carries the confirmation proof", () =>
  Effect.runPromise(
    Effect.forEach(
      cases,
      (entry) =>
        Effect.gen(function* () {
          const output = capture(entry.input);
          const cli = makeCli(
            dependencies(entry.operation, () =>
              Effect.succeed({
                ok: true,
                value: entry.result as RoutineResult,
              }),
            ),
          );
          assert.equal(
            yield* cli(["routine", ...entry.action], "0.0.0", output.io),
            0,
          );
          const text = output.stdout.join("");
          assert.equal(text.includes(confirmation.proof), false);
          assert.ok(text.includes(routineId));
        }),
      { discard: true },
    ),
  ));

const invalidSyntax = [
  [],
  ["create"],
  ["show"],
  ["show", routineId, "extra"],
  ["runs", routineId, "extra"],
  ["runs", "--limit", "0"],
  ["runs", "--limit", "101"],
  ["runs", "--state", "active"],
  ["list", "extra"],
  ["list", "--state", "all"],
  ["list", "--limit", "101"],
  ["pause"],
  ["pause", routineId, "--command-id", "command_pause"],
  ["run"],
  ["run", routineId, "extra"],
  ["run", routineId, "--expected-revision", "1"],
  ["create", "--dry-run"],
  ["create", "--confirm-stdin", "--yes"],
] as const;
invalidSyntax.forEach((action) => {
  void test(`routine rejects syntax '${action.join(" ")}' before transport`, () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const output = capture(createInput);
        const cli = makeCli({} as CliDependencies);
        assert.equal(
          yield* cli(["--json", "routine", ...action], "0.0.0", output.io),
          64,
        );
        assert.deepEqual(output.stdout, []);
        assert.equal(
          JSON.parse(output.stderr.join("")).error.code,
          "invalid_argument",
        );
      }),
    ));
});

[
  { ...createInput, schedule: { expression: "*/15 * * *", timezone: "UTC" } },
  { ...createInput, schedule: { ...routine.schedule, timezone: "../etc" } },
  { ...createInput, template: { projectId: "project_01", prompt: "Go." } },
  { ...createInput, template: { ...routine.template, prompt: "" } },
  { ...createInput, ...confirmation, proof: "short" },
].forEach((input) => {
  void test("routine rejects an inexact or forged create input before transport", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const output = capture(input);
        const cli = makeCli({} as CliDependencies);
        const command = "proof" in input ? "--confirm-stdin" : "--input-stdin";
        assert.equal(
          yield* cli(
            [
              "--json",
              "routine",
              "create",
              command,
              ...("proof" in input ? [] : ["--dry-run"]),
            ],
            "0.0.0",
            output.io,
          ),
          64,
        );
        assert.equal(
          output.stderr.join("").includes(confirmation.proof),
          false,
        );
      }),
    ));
});

void test("an unverified routine confirmation keeps its exact recovery command ID", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const output = capture({ ...createInput, ...confirmation });
      const cli = makeCli(
        dependencies("confirmRoutineCreate", () =>
          Effect.succeed({
            error: {
              code: "outcome_unknown",
              message: "The mutation result could not be verified.",
              retryable: false,
            },
            ok: false,
          }),
        ),
      );
      assert.equal(
        yield* cli(
          ["--json", "routine", "create", "--confirm-stdin"],
          "0.0.0",
          output.io,
        ),
        76,
      );
      assert.deepEqual(JSON.parse(output.stderr.join("")).recovery, {
        commandId: createInput.commandId,
      });
    }),
  ));

void test("a refused schedule reports its typed code", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const output = capture(createInput);
      const cli = makeCli(
        dependencies("previewRoutineCreate", () =>
          Effect.succeed({
            error: {
              code: "routine_interval_too_short",
              message: "A routine fires at most every 5 minutes.",
              retryable: false,
            },
            ok: false,
          }),
        ),
      );
      assert.equal(
        yield* cli(
          ["--json", "routine", "create", "--input-stdin", "--dry-run"],
          "0.0.0",
          output.io,
        ),
        70,
      );
      assert.equal(
        JSON.parse(output.stderr.join("")).error.code,
        "routine_interval_too_short",
      );
      assert.deepEqual(output.stdout, []);
    }),
  ));

void test("routine create confirms the --json --dry-run output piped back, without the preview's own fields", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const previewCase = cases[2];
      const confirmCase = cases[3];
      const preview = capture(previewCase.input);
      const previewCli = makeCli(
        dependencies("previewRoutineCreate", () =>
          Effect.succeed({
            ok: true,
            value: previewCase.result,
          }),
        ),
      );
      assert.equal(
        yield* previewCli(
          ["--json", "routine", "create", "--input-stdin", "--dry-run"],
          "0.0.0",
          preview.io,
        ),
        0,
      );
      const piped = JSON.parse(preview.stdout.join("")) as unknown;
      const confirmed: unknown[] = [];
      const output = capture(piped);
      const confirmCli = makeCli(
        dependencies("confirmRoutineCreate", (input) =>
          Effect.sync(() => {
            confirmed.push(input);
            return { ok: true, value: confirmCase.result };
          }),
        ),
      );
      assert.equal(
        yield* confirmCli(
          ["--json", "routine", "create", "--confirm-stdin"],
          "0.0.0",
          output.io,
        ),
        0,
      );
      assert.deepEqual(confirmed, [confirmCase.input]);
    }),
  ));

/** Runs `routine create --input-stdin --dry-run` on `input` and returns its exit code, refusal and Node calls. */
const createRefusal = (input: unknown) =>
  Effect.gen(function* () {
    const calls: unknown[] = [];
    const output = capture(input);
    const cli = makeCli(
      dependencies("previewRoutineCreate", (parameters) =>
        Effect.sync(() => {
          calls.push(parameters);
          return { ok: true, value: cases[2].result };
        }),
      ),
    );
    const code = yield* cli(
      ["--json", "routine", "create", "--input-stdin", "--dry-run"],
      "0.0.0",
      output.io,
    );
    const { message } = (
      JSON.parse(output.stderr.join("")) as { error: { message: string } }
    ).error;
    return { calls, code, message };
  });

void test("routine create names a schedule's wrong fields and the shapes a schedule takes, before any Node is asked", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { calls, code, message } = yield* createRefusal({
        ...createInput,
        schedule: { cron: "0 4 1 1 *", timeZone: "UTC" },
      });
      assert.equal(code, 64);
      assert.deepEqual(calls, []);
      assert.match(message, /^The routine input is invalid: schedule cron /u);
      assert.match(message, /schedule timeZone /u);
      assert.match(
        message,
        /\{"expression": "30 7 \* \* 1-5", "timezone": "Europe\/Paris"\}/u,
      );
      assert.match(message, /\{"at": /u);
      assert.match(message, /\{"everyMinutes": 90, "startsAt": /u);
      assert.match(message, /\{"event": "session\.stopped"\}/u);
      assert.doesNotMatch(message, /0 4 1 1/u);
    }),
  ));

(
  [
    [
      "interval",
      { everyMinutes: 60 },
      /^The routine input is invalid: schedule startsAt MissingKey; a schedule is one of /u,
    ],
    [
      "once",
      { at: "tomorrow" },
      /^The routine input is invalid: schedule at [^;]+; a schedule is one of /u,
    ],
    [
      "event",
      { event: 7 },
      /^The routine input is invalid: schedule event [^;]+; a schedule is one of /u,
    ],
  ] as const
).forEach(([kind, schedule, named]) => {
  void test(`routine create names a wrong ${kind} schedule's own fields, not a cron schedule's`, () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const { calls, code, message } = yield* createRefusal({
          ...createInput,
          schedule,
        });
        assert.equal(code, 64);
        assert.deepEqual(calls, []);
        assert.match(message, named);
        assert.doesNotMatch(message, /schedule (?:expression|timezone) /u);
        assert.doesNotMatch(message, /tomorrow/u);
      }),
    ));
});

void test("routine create names a missing template field, without the schedule shapes", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { calls, code, message } = yield* createRefusal({
        ...createInput,
        template: { executor: "claude-code", projectId: "project_01" },
      });
      assert.equal(code, 64);
      assert.deepEqual(calls, []);
      assert.match(message, /^The routine input is invalid: template prompt /u);
      assert.doesNotMatch(message, /everyMinutes/u);
    }),
  ));

void test("routine create explains when a target Session's template also names an executor", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { calls, code, message } = yield* createRefusal({
        ...createInput,
        template: {
          ...createInput.template,
          mode: "continue",
          prompt: "private prompt fixture",
          sessionId: "session_target",
        },
      });
      assert.equal(code, 64);
      assert.deepEqual(calls, []);
      assert.match(
        message,
        /a target Session only in the continue mode with no route of its own/u,
      );
      assert.doesNotMatch(message, /private prompt fixture/u);
    }),
  ));

void test("routine create without a flag or a person previews nothing and names the flags", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const calls: unknown[] = [];
      const output = capture(createInput);
      const cli = makeCli(
        dependencies("previewRoutineCreate", (input) =>
          Effect.sync(() => {
            calls.push(input);
            return {
              error: { code: "x", message: "x", retryable: false },
              ok: false,
            };
          }),
        ),
      );
      assert.equal(
        yield* cli(["routine", "create", "--input-stdin"], "0.0.0", output.io),
        64,
      );
      assert.deepEqual(calls, []);
      assert.match(output.stderr.join(""), /--dry-run.*--confirm-stdin/u);
    }),
  ));

/** A Node that previews and confirms a disable, recording what each call received. */
const disablingNode = () => {
  const previews: unknown[] = [];
  const confirmations: unknown[] = [];
  const cli = makeCli({
    confirmRoutineDisable: (input: unknown) =>
      Effect.sync(() => {
        confirmations.push(input);
        return { ok: true as const, value: disabled };
      }),
    previewRoutineDisable: (input: unknown) =>
      Effect.sync(() => {
        previews.push(input);
        return { ok: true as const, value: disablePreview };
      }),
  } as Partial<CliDependencies> as CliDependencies);
  return { cli, confirmations, previews };
};

void test("routine disable shows a person the routine, then confirms what they read", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const node = disablingNode();
      const output = capture(undefined, "y");
      assert.equal(
        yield* node.cli(
          ["routine", "disable", ...transitionArguments],
          "0.0.0",
          output.io,
        ),
        0,
      );
      assert.deepEqual(node.previews, [transitionInput]);
      assert.deepEqual(node.confirmations, [disableConfirmation]);
      assert.deepEqual(output.asked, ["Disable this routine for good? [y/N] "]);
      const shown = output.stderr.join("");
      assert.match(
        shown,
        /Disable routine routine_a+ "Quarter hour" at revision 1\. It fires no more Sessions and cannot be resumed\./u,
      );
      assert.equal(shown.includes(confirmation.proof), false);
    }),
  ));

void test("a person who declines the disable changes nothing", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const node = disablingNode();
      const output = capture(undefined, "n");
      assert.equal(
        yield* node.cli(
          ["routine", "disable", ...transitionArguments],
          "0.0.0",
          output.io,
        ),
        1,
      );
      assert.deepEqual(node.previews, [transitionInput]);
      assert.deepEqual(node.confirmations, []);
      assert.match(output.stderr.join(""), /Cancelled; nothing changed\./u);
    }),
  ));

void test("routine disable without a flag or a person previews nothing and names the flags", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const node = disablingNode();
      const output = capture();
      assert.equal(
        yield* node.cli(
          ["routine", "disable", ...transitionArguments],
          "0.0.0",
          output.io,
        ),
        64,
      );
      assert.deepEqual([node.previews, node.confirmations], [[], []]);
      assert.match(output.stderr.join(""), /--dry-run.*--confirm-stdin/u);
    }),
  ));

const invalidDisable = [
  ["disable", routineId, "extra", "--expected-revision", "1", "--dry-run"],
  ["disable", "--expected-revision", "1", "--dry-run"],
  ["disable", routineId, "--command-id", "command_pause", "--dry-run"],
  ["disable", routineId, "--expected-revision", "x", "--dry-run"],
  ["disable", ...transitionArguments, "--dry-run", "--confirm-stdin"],
  ["disable", routineId, "--confirm-stdin"],
] as const;
invalidDisable.forEach((action) => {
  void test(`routine rejects disable syntax '${action.join(" ")}' before the Node`, () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const node = disablingNode();
        const output = capture(disablePreview);
        assert.equal(
          yield* node.cli(["--json", "routine", ...action], "0.0.0", output.io),
          64,
        );
        assert.deepEqual([node.previews, node.confirmations], [[], []]);
        assert.deepEqual(output.stdout, []);
        assert.equal(
          JSON.parse(output.stderr.join("")).error.code,
          "invalid_argument",
        );
      }),
    ));
});

void test("routine disable confirms the --json --dry-run output piped back, without the routine name", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const previewing = disablingNode();
      const preview = capture();
      assert.equal(
        yield* previewing.cli(
          ["--json", "routine", "disable", ...transitionArguments, "--dry-run"],
          "0.0.0",
          preview.io,
        ),
        0,
      );
      const confirming = disablingNode();
      assert.equal(
        yield* confirming.cli(
          ["--json", "routine", "disable", "--confirm-stdin"],
          "0.0.0",
          capture(JSON.parse(preview.stdout.join(""))).io,
        ),
        0,
      );
      assert.deepEqual(confirming.confirmations, [disableConfirmation]);
      assert.deepEqual(confirming.previews, []);
    }),
  ));

[
  { ...disablePreview, proof: "short" },
  { ...disablePreview, routineId: "routine_x" },
  { ...transitionInput },
].forEach((piped) => {
  void test("routine disable refuses an inexact piped preview before the Node", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const node = disablingNode();
        const output = capture(piped);
        assert.equal(
          yield* node.cli(
            ["--json", "routine", "disable", "--confirm-stdin"],
            "0.0.0",
            output.io,
          ),
          64,
        );
        assert.deepEqual(node.confirmations, []);
        assert.equal(
          output.stderr.join("").includes(confirmation.proof),
          false,
        );
      }),
    ));
});

/** The production CLI over a scripted Node transport; standard input is `input` as JSON. */
const viaNode = (
  transport: (requests: unknown[]) => MaiaTransport,
  input?: unknown,
) => {
  const requests: unknown[] = [];
  const output = capture(input);
  const cli = makeCli(
    scriptedDependencies(
      scriptedConnector(scriptedConnection(transport(requests))),
      NO_REMOTE_NODES,
    ),
  );
  return {
    output,
    requests,
    run: (argv: readonly string[]) =>
      Effect.runPromise(cli(argv, "0.0.0", output.io)),
  };
};

void test("routine disable sends the preview, then the exact confirmation, over the protocol", async () => {
  const previewing = viaNode((requests) =>
    scriptedTransport(() => ({ ok: true, result: disablePreview }), requests),
  );
  assert.equal(
    await previewing.run([
      "--json",
      "routine",
      "disable",
      ...transitionArguments,
      "--dry-run",
    ]),
    0,
  );
  assert.deepEqual(previewing.requests, [
    { method: "routine.disable.preview", parameters: transitionInput },
  ]);
  assert.deepEqual(JSON.parse(previewing.output.stdout.join("")), {
    ok: true,
    result: { command: "routine.disable.preview", result: disablePreview },
  });
  const confirming = viaNode(
    (requests) =>
      scriptedTransport(() => ({ ok: true, result: disabled }), requests),
    disablePreview,
  );
  assert.equal(
    await confirming.run(["--json", "routine", "disable", "--confirm-stdin"]),
    0,
  );
  assert.deepEqual(confirming.requests, [
    { method: "routine.disable.confirm", parameters: disableConfirmation },
  ]);
});

void test("an unverified disable confirmation keeps its exact recovery command ID", async () => {
  const confirming = viaNode(
    (requests) => ({
      request: (envelope) => {
        requests.push(envelope.payload);
        return Promise.reject(new MaiaClientError("outcome_unknown", "Lost."));
      },
    }),
    disablePreview,
  );
  assert.equal(
    await confirming.run(["--json", "routine", "disable", "--confirm-stdin"]),
    76,
  );
  const failure = JSON.parse(confirming.output.stderr.join("")) as {
    readonly recovery: unknown;
  };
  assert.deepEqual(failure.recovery, { commandId: transitionInput.commandId });
  assert.equal(
    confirming.output.stderr.join("").includes(confirmation.proof),
    false,
  );
});

void test("routine run shows a person the routine, then confirms the run they read", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const calls: unknown[] = [];
      const answer = (value: RoutineResult) => (input: unknown) =>
        Effect.sync(() => {
          calls.push(input);
          return { ok: true as const, value };
        });
      const cli = makeCli({
        confirmRoutineRun: answer(ran),
        previewRoutineRun: answer(runPreview),
      } as Partial<CliDependencies> as CliDependencies);
      const output = capture(undefined, "y");
      assert.equal(
        yield* cli(
          ["routine", "run", ...transitionArguments],
          "0.0.0",
          output.io,
        ),
        0,
      );
      assert.deepEqual(calls, [transitionInput, disableConfirmation]);
      assert.deepEqual(output.asked, ["Run this routine now? [y/N] "]);
      assert.match(
        output.stderr.join(""),
        /Run routine routine_a+ "Quarter hour" at revision 1 now; it starts one Session\./u,
      );
      assert.equal(output.stdout.join(""), ranText);
    }),
  ));

/** The Node answers a run preview for the command ID it received. */
const runPreviewAnswer = (payload: unknown): ScriptedAnswer => ({
  ok: true,
  result: {
    ...runPreview,
    ...(payload as { readonly parameters: object }).parameters,
  },
});

void test("routine run previews with a fresh command ID, then sends the exact confirmation, over the protocol", async () => {
  const previewing = viaNode((requests) =>
    scriptedTransport(runPreviewAnswer, requests),
  );
  assert.equal(
    await previewing.run([
      "--json",
      "routine",
      "run",
      routineId,
      "--expected-revision",
      "1",
      "--dry-run",
    ]),
    0,
  );
  const [request] = previewing.requests as [
    { readonly parameters: { readonly commandId: string } },
  ];
  const { commandId } = request.parameters;
  assert.match(commandId, /^command_/u);
  assert.deepEqual(previewing.requests, [
    {
      method: "routine.run.preview",
      parameters: { ...transitionInput, commandId },
    },
  ]);
  const confirming = viaNode(
    (requests) =>
      scriptedTransport(() => ({ ok: true, result: ran }), requests),
    runPreview,
  );
  assert.equal(
    await confirming.run(["--json", "routine", "run", "--confirm-stdin"]),
    0,
  );
  assert.deepEqual(confirming.requests, [
    { method: "routine.run.confirm", parameters: disableConfirmation },
  ]);
  assert.deepEqual(JSON.parse(confirming.output.stdout.join("")), {
    ok: true,
    result: { command: "routine.run.confirm", result: ran },
  });
});

[
  { code: "routine_busy", exit: 75, retryable: true },
  { code: "held", exit: 75, retryable: true },
  { code: "routine_not_active", exit: 70, retryable: false },
  { code: "connection_disabled", exit: 70, retryable: false },
  { code: "resource_not_found", exit: 66, retryable: false },
].forEach(({ code, exit, retryable }) => {
  void test(`a routine run the Node refuses with ${code} exits ${String(exit)} and names the code`, async () => {
    const node = viaNode((requests) =>
      scriptedTransport(
        () => ({ error: { code, message: "Refused.", retryable }, ok: false }),
        requests,
      ),
    );
    assert.equal(
      await node.run([
        "--json",
        "routine",
        "run",
        ...transitionArguments,
        "--dry-run",
      ]),
      exit,
    );
    assert.deepEqual(node.requests, [
      { method: "routine.run.preview", parameters: transitionInput },
    ]);
    assert.deepEqual(node.output.stdout, []);
    assert.equal(JSON.parse(node.output.stderr.join("")).error.code, code);
  });
});

void test("an unverified routine run confirmation keeps its command ID to retry with", async () => {
  const node = viaNode(
    () => ({
      request: () =>
        Promise.reject(new MaiaClientError("outcome_unknown", "Lost.")),
    }),
    runPreview,
  );
  assert.equal(
    await node.run(["--json", "routine", "run", "--confirm-stdin"]),
    76,
  );
  assert.deepEqual(JSON.parse(node.output.stderr.join("")).recovery, {
    commandId: transitionInput.commandId,
  });
  assert.equal(node.output.stderr.join("").includes(confirmation.proof), false);
});

void test("routine runs sends one read over the protocol and prints the fires it returns", async () => {
  const node = viaNode((requests) =>
    scriptedTransport(
      () => ({
        ok: true,
        result: { items: [eventFire, fire], method: "routine.runs" },
      }),
      requests,
    ),
  );
  assert.equal(
    await node.run(["routine", "runs", routineId, "--limit", "2"]),
    0,
  );
  assert.deepEqual(node.requests, [
    { method: "routine.runs", parameters: { limit: 2, routineId } },
  ]);
  const lines = node.output.stdout
    .join("")
    .split("\n")
    .map((line) => line.split(/ {2,}/u));
  assert.deepEqual(lines[1]?.slice(0, 4), [
    routineId,
    eventFire.scheduledAt,
    `event:${eventFire.eventId}`,
    "started",
  ]);
  assert.deepEqual(lines[2]?.slice(0, 4), [
    routineId,
    fire.scheduledAt,
    "cron",
    "skipped",
  ]);
});

void test("routine runs without an ID reads the fires of every routine on the Node", async () => {
  const node = viaNode((requests) =>
    scriptedTransport(
      () => ({ ok: true, result: { items: [], method: "routine.runs" } }),
      requests,
    ),
  );
  assert.equal(await node.run(["--json", "routine", "runs"]), 0);
  assert.deepEqual(node.requests, [
    { method: "routine.runs", parameters: { limit: 20 } },
  ]);
  assert.deepEqual(JSON.parse(node.output.stdout.join("")), {
    ok: true,
    result: {
      command: "routine.runs",
      result: { items: [], method: "routine.runs" },
    },
  });
});

void test("routine runs for a routine the Node does not hold exits 66 and names the code", async () => {
  const node = viaNode((requests) =>
    scriptedTransport(
      () => ({
        error: {
          code: "resource_not_found",
          message: "No such routine.",
          retryable: false,
        },
        ok: false,
      }),
      requests,
    ),
  );
  assert.equal(await node.run(["--json", "routine", "runs", routineId]), 66);
  assert.equal(
    JSON.parse(node.output.stderr.join("")).error.code,
    "resource_not_found",
  );
});

(
  [
    ["an event", { event: "session.completed" }],
    ["a once", { at: "2026-10-05T09:00:00.000Z" }],
    ["an interval", { everyMinutes: 90, startsAt: "2026-10-01T06:00:00.000Z" }],
  ] as const
).forEach(([kind, schedule]) => {
  void test(`routine create passes ${kind} schedule through to the Node unchanged`, async () => {
    const scheduledInput = { ...createInput, schedule };
    const calls: unknown[] = [];
    const output = capture(scheduledInput);
    const cli = makeCli(
      dependencies("previewRoutineCreate", (input) =>
        Effect.sync(() => {
          calls.push(input);
          return {
            ok: true,
            value: {
              ...scheduledInput,
              ...issued,
              method: "routine.create.preview",
              nextFires: [],
              routineId,
            },
          };
        }),
      ),
    );
    const code = await Effect.runPromise(
      cli(
        ["--json", "routine", "create", "--input-stdin", "--dry-run"],
        "0.0.0",
        output.io,
      ),
    );
    assert.equal(code, 0);
    assert.deepEqual(calls, [scheduledInput]);
  });
});

void test("routine create sends a precheck to the Node and confirms the piped preview without its digest", async () => {
  const precheck = {
    command: ["/bin/sh", "scripts/precheck.sh"],
    timeoutSeconds: 30,
  };
  const checkedInput = { ...createInput, precheck };
  const previewed = {
    ...checkedInput,
    ...issued,
    method: "routine.create.preview",
    nextFires: ["2026-10-01T00:15:00.000Z"],
    precheckDigest: `sha256:${"d".repeat(64)}`,
    routineId,
  } as const;
  const previews: unknown[] = [];
  const preview = capture(checkedInput);
  const previewCli = makeCli(
    dependencies("previewRoutineCreate", (input) =>
      Effect.sync(() => {
        previews.push(input);
        return { ok: true, value: previewed };
      }),
    ),
  );
  assert.equal(
    await Effect.runPromise(
      previewCli(
        ["--json", "routine", "create", "--input-stdin", "--dry-run"],
        "0.0.0",
        preview.io,
      ),
    ),
    0,
  );
  assert.deepEqual(previews, [checkedInput]);
  const confirms: unknown[] = [];
  const piped = capture(JSON.parse(preview.stdout.join("")) as unknown);
  const confirmCli = makeCli(
    dependencies("confirmRoutineCreate", (input) =>
      Effect.sync(() => {
        confirms.push(input);
        return {
          ok: true,
          value: {
            actorId,
            commandId: createInput.commandId,
            delivery: "new",
            inputDigest: confirmation.inputDigest,
            method: "routine.create.confirm",
            receipt: {
              ...receipt,
              aggregateRevision: "1",
              commandId: createInput.commandId,
              method: "routine.create.confirm",
            },
            routine: {
              ...routine,
              precheck: { ...precheck, digest: previewed.precheckDigest },
            },
          },
        };
      }),
    ),
  );
  assert.equal(
    await Effect.runPromise(
      confirmCli(
        ["--json", "routine", "create", "--confirm-stdin"],
        "0.0.0",
        piped.io,
      ),
    ),
    0,
  );
  assert.deepEqual(confirms, [{ ...checkedInput, ...confirmation }]);
});

type Sent = {
  readonly method: string;
  readonly parameters: { readonly commandId: string };
};

/**
 * A Node whose routine reads at revision 3 and that answers a change with
 * `result`, for the command ID and the revision the request names.
 */
const bareNode = (result: object) =>
  viaNode((requests) =>
    scriptedTransport((payload): ScriptedAnswer => {
      const { method, parameters } = payload as Sent;
      if (method === "routine.show")
        return {
          ok: true,
          result: { fires: [], method, routine: { ...routine, revision: "3" } },
        };
      const { commandId } = parameters;
      return {
        ok: true,
        result:
          "receipt" in result
            ? {
                ...result,
                receipt: { ...(result.receipt as object), commandId },
              }
            : { ...result, ...parameters },
      };
    }, requests),
  );

const pausedNow = {
  ...paused,
  routine: { ...createdPaused, revision: "2" },
} as const;
const resumed = {
  ...paused,
  method: "routine.resume",
  receipt: { ...receipt, method: "routine.resume" },
  routine: { ...routine, revision: "2" },
} as const;

(
  [
    [["pause", routineId], "routine.pause", pausedNow],
    [["resume", routineId], "routine.resume", resumed],
    [["run", routineId, "--dry-run"], "routine.run.preview", runPreview],
    [
      ["disable", routineId, "--dry-run"],
      "routine.disable.preview",
      disablePreview,
    ],
  ] as const
).forEach(([action, method, result]) => {
  void test(`routine ${action[0]} with no revision named reads the routine and acts at that revision`, async () => {
    const node = bareNode(result);
    assert.equal(await node.run(["--json", "routine", ...action]), 0);
    const [, changed] = node.requests as [unknown, Sent];
    const { commandId } = changed.parameters;
    assert.match(commandId, /^command_/u);
    assert.deepEqual(node.requests, [
      { method: "routine.show", parameters: { routineId } },
      { method, parameters: { commandId, expectedRevision: "3", routineId } },
    ]);
  });
});
