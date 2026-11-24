import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

import {
  MAIA_PROTOCOL_VERSION,
  MAX_BOARD_PLAN_JSON_BYTES,
  MAX_BOARD_PLAN_TASKS,
} from "@maiaos/sdk";
import { Effect, Ref } from "effect";

import { type CliIo, makeCli } from "../index.js";
import {
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
} from "../testing/scripted-node.js";

const at = "2026-11-23T09:00:00.000Z";
const tasks = [
  { key: "build", path: "dev", text: "Build it." },
  {
    assignee: `agent_${"a".repeat(32)}`,
    key: "review",
    needs: ["build", "task_00"],
    path: "review",
    text: "Review it.",
  },
];
const planned = (delivery: "duplicate" | "new") => ({
  commandId: "command_plan",
  delivery,
  method: "board.task.plan",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "1",
    commandId: "command_plan",
    createdAt: at,
    eventCursor: "1",
    method: "board.task.plan",
    receiptId: "receipt_01",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "board_01", type: "board" },
    updatedAt: at,
  },
  tasks: [
    { id: "task_01", key: "build", path: "dev", revision: "1", state: "ready" },
    {
      id: "task_02",
      key: "review",
      path: "review",
      revision: "1",
      state: "waiting",
    },
  ],
});

type Answer =
  | {
      readonly error: {
        readonly code: string;
        readonly message: string;
        readonly retryable: boolean;
      };
      readonly ok: false;
    }
  | { readonly ok: true; readonly result: unknown };

const fixture = (answer: Answer, input = "") =>
  Effect.gen(function* () {
    const stdout = yield* Ref.make<readonly string[]>([]);
    const stderr = yield* Ref.make<readonly string[]>([]);
    const requests = yield* Ref.make<readonly unknown[]>([]);
    const stdin = yield* Ref.make<readonly string[]>([]);
    const io: CliIo = {
      stderr: (text) => {
        Effect.runSync(Ref.update(stderr, (values) => [...values, text]));
      },
      stdin: (request) =>
        Ref.update(stdin, (labels) => [...labels, request.label]).pipe(
          Effect.as(input),
        ),
      stdout: (text) => {
        Effect.runSync(Ref.update(stdout, (values) => [...values, text]));
      },
    };
    const transport = {
      request: (envelope: {
        readonly messageId: string;
        readonly payload: unknown;
      }) =>
        Effect.runPromise(
          Ref.update(requests, (values) => [...values, envelope.payload]).pipe(
            Effect.as({
              correlationId: envelope.messageId,
              kind: "response" as const,
              messageId: "response_01",
              payload: answer,
              protocolVersion: MAIA_PROTOCOL_VERSION,
            }),
          ),
        ),
    };
    const cli = makeCli(
      scriptedDependencies(scriptedConnector(scriptedConnection(transport))),
    );
    return {
      requests,
      run: (argv: readonly string[]) => cli(argv, "0.0.0", io),
      stderr,
      stdin,
      stdout,
    };
  });

/** Plan files in this file's own temporary folder, removed after its tests. */
const folder = mkdtempSync(join(tmpdir(), "maia-cli-board-plan-"));
after(() => {
  rmSync(folder, { force: true, recursive: true });
});
let files = 0;
const planFile = (content: string): string => {
  files += 1;
  const path = join(folder, `plan-${String(files)}.json`);
  writeFileSync(path, content);
  return path;
};

const planArgv = (source: string) => [
  "board",
  "tasks",
  "plan",
  source,
  "--workspace",
  "workspace_01",
  "--as",
  "planner",
  "--command-id",
  "command_plan",
];

const request = {
  method: "board.task.plan",
  parameters: {
    as: "planner",
    commandId: "command_plan",
    tasks,
    workspaceId: "workspace_01",
  },
};

void test("board tasks plan sends a plan file as one request and prints each task", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const file = planFile(JSON.stringify({ tasks }));
      const output = yield* fixture({ ok: true, result: planned("new") });
      assert.equal(yield* output.run(planArgv(file)), 0);
      assert.deepEqual(yield* Ref.get(output.requests), [request]);
      assert.deepEqual(yield* Ref.get(output.stdin), []);
      assert.equal(
        (yield* Ref.get(output.stdout)).join(""),
        [
          "TASK     KEY     STATE    PATH",
          "task_01  build   ready    dev",
          "task_02  review  waiting  review",
          "",
        ].join("\n"),
      );
    }),
  ));

void test("board tasks plan - reads standard input, and a replay says it created nothing", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const json = yield* fixture(
        { ok: true, result: planned("duplicate") },
        JSON.stringify({ tasks }),
      );
      assert.equal(yield* json.run(["--json", ...planArgv("-")]), 0);
      assert.deepEqual(yield* Ref.get(json.stdin), ["board plan"]);
      assert.deepEqual(yield* Ref.get(json.requests), [request]);
      assert.deepEqual(JSON.parse((yield* Ref.get(json.stdout)).join("")), {
        ok: true,
        result: { command: "board.task.plan", result: planned("duplicate") },
      });
      const text = yield* fixture(
        { ok: true, result: planned("duplicate") },
        JSON.stringify({ tasks }),
      );
      assert.equal(yield* text.run(planArgv("-")), 0);
      assert.match(
        (yield* Ref.get(text.stdout)).join(""),
        /\nreplayed: command_plan created no task\n$/u,
      );
    }),
  ));

void test("board tasks plan prints the reason and next step of a plan the Node refuses", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const file = planFile(JSON.stringify({ tasks }));
      const refusal = {
        error: {
          code: "board_plan_invalid",
          message: "The plan contains a cycle through `build`.",
          retryable: false,
        },
        ok: false,
      } as const;
      const output = yield* fixture(refusal);
      assert.equal(yield* output.run(planArgv(file)), 70);
      assert.equal(
        (yield* Ref.get(output.stderr)).join(""),
        "maia: The plan contains a cycle through `build`.\nReason: board_plan_invalid. Next: maia board tasks plan --help\n",
      );
    }),
  ));

void test("board tasks plan refuses a misspelt field, a wrong shape or an unreadable file before any request", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const typo = [{ key: "a", need: ["b"], path: "dev", text: "A." }];
      const sources = [
        planFile(JSON.stringify({ tasks: typo })),
        planFile(JSON.stringify({ tasks, workspaceId: "w" })),
        planFile("{ tasks: "),
        join(folder, "missing.json"),
        planFile(
          JSON.stringify({
            tasks: Array.from({ length: MAX_BOARD_PLAN_TASKS + 1 }, () => ({})),
          }),
        ),
      ];
      const output = yield* fixture({ ok: true, result: planned("new") });
      const exits = yield* Effect.forEach(sources, (source) =>
        output.run(planArgv(source)),
      );
      assert.deepEqual(exits, [64, 64, 64, 64, 64]);
      const stderr = (yield* Ref.get(output.stderr)).join("");
      assert.match(stderr, /Reason: invalid_argument\./u);
      assert.match(
        stderr,
        new RegExp(
          `The plan must hold at most ${String(MAX_BOARD_PLAN_TASKS)} tasks\\.`,
          "u",
        ),
      );
      assert.match(stderr, /The plan must be \{ "tasks": \[\.\.\.\] \}\./u);
      assert.match(stderr, /The plan must be one JSON document\./u);
      assert.match(
        stderr,
        /The plan must name a readable file, or - for standard input\./u,
      );
      assert.deepEqual(yield* Ref.get(output.requests), []);
    }),
  ));

/** JSON whose every ASCII string, names included, writes each character as `\uXXXX`. */
const escapedJson = (value: unknown): string =>
  JSON.stringify(value).replaceAll(/"([^"]*)"/gu, (_match, text: string) => {
    const escaped = text.replaceAll(
      /./gu,
      (c) => `\\u${(c.codePointAt(0) ?? 0).toString(16).padStart(4, "0")}`,
    );
    return `"${escaped}"`;
  });

/** 32 tasks of 150 labels, the longest key and value, with `text` in the first. */
const longTasks = (text: string) =>
  Array.from({ length: 32 }, (_, index) => ({
    assignee: `agent_${"a".repeat(32)}`,
    key: `k${String(index)}`,
    labels: Array.from({ length: 150 }, (_label, label) => ({
      key: `l${String(label)}`.padEnd(64, "l"),
      value: "v".repeat(128),
    })),
    path: "dev",
    text: index === 0 ? text : "A",
  }));
const compactBytes = (value: unknown): number =>
  Buffer.byteLength(JSON.stringify(value));
/** What the CLI reads of a plan file: 6 bytes per byte of the bound, and the wrapper. */
const READ_LIMIT_BYTES = 6 * (MAX_BOARD_PLAN_JSON_BYTES + '{"tasks":}'.length);
const plannedAll = (tasks: readonly { key: string; path: string }[]) => ({
  ...planned("new"),
  tasks: tasks.map(({ key, path }, index) => ({
    id: `task_${String(index)}`,
    key,
    path,
    revision: "1",
    state: "ready",
  })),
});

void test("board tasks plan reads a plan at the protocol's bound, every character escaped", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const padding = "A".repeat(
        1 + MAX_BOARD_PLAN_JSON_BYTES - compactBytes(longTasks("A")),
      );
      const atBound = longTasks(padding);
      assert.equal(compactBytes(atBound), MAX_BOARD_PLAN_JSON_BYTES);
      const escaped = escapedJson({ tasks: atBound });
      assert.ok(escaped.length > 5 * 1024 * 1024);
      assert.ok(escaped.length <= READ_LIMIT_BYTES);
      const output = yield* fixture({
        ok: true,
        result: plannedAll(atBound),
      });
      assert.equal(yield* output.run(planArgv(planFile(escaped))), 0);
      assert.deepEqual(yield* Ref.get(output.requests), [
        { ...request, parameters: { ...request.parameters, tasks: atBound } },
      ]);
    }),
  ));

void test("board tasks plan refuses a plan over the bound before any request", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const padding = "A".repeat(
        2 + MAX_BOARD_PLAN_JSON_BYTES - compactBytes(longTasks("A")),
      );
      const over = longTasks(padding);
      assert.equal(compactBytes(over), MAX_BOARD_PLAN_JSON_BYTES + 1);
      const output = yield* fixture({ ok: true, result: plannedAll(over) });
      assert.equal(
        yield* output.run(planArgv(planFile(JSON.stringify({ tasks: over })))),
        64,
      );
      assert.match(
        (yield* Ref.get(output.stderr)).join(""),
        /as compact JSON/u,
      );
      assert.deepEqual(yield* Ref.get(output.requests), []);
    }),
  ));

void test("board tasks plan reads a file of exactly the read limit and refuses one byte more", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const json = JSON.stringify({ tasks });
      const output = yield* fixture({ ok: true, result: planned("new") });
      const exits = yield* Effect.forEach(
        [READ_LIMIT_BYTES, READ_LIMIT_BYTES + 1],
        (size) => output.run(planArgv(planFile(json.padEnd(size, " ")))),
      );
      assert.deepEqual(exits, [0, 64]);
      assert.match(
        (yield* Ref.get(output.stderr)).join(""),
        new RegExp(
          `The plan file must hold at most ${String(READ_LIMIT_BYTES)} bytes\\.`,
          "u",
        ),
      );
      assert.deepEqual(yield* Ref.get(output.requests), [request]);
    }),
  ));
