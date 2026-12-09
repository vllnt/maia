import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/sdk";
import { Effect, Ref } from "effect";

import { type CliIo, makeCli } from "../../index.js";
import {
  type CliNodeConnector,
  makeCallClient,
  makeCliNodeOperations,
} from "../../local-node/index.js";
import { testEnvironment } from "../../testing/cli.js";
import {
  NO_REMOTE_NODES,
  scriptedConnection,
  scriptedDependencies,
} from "../../testing/scripted-node.js";

const digest = `sha256:${"d".repeat(64)}`;
const pending = {
  approvalId: "approval_01",
  createdAt: "2026-10-03T12:00:00.000Z",
  executor: "codex-cli",
  expiresAt: "2026-10-03T12:10:00.000Z",
  forSessionOffered: true,
  kind: "command",
  reason: "Writes outside the worktree.",
  requestDigest: digest,
  revision: "1",
  schemaVersion: "maia.approval/v1",
  sessionId: "session_01",
  status: "pending",
  summary: "touch /tmp/outside\n(in /work)",
  turnId: "turn_01",
  workspaceId: "workspace_01",
} as const;
const question = {
  ...pending,
  forSessionOffered: false,
  kind: "question",
  options: [
    { label: "Postgres", optionId: "option_1" },
    { label: "SQLite", optionId: "option_2" },
  ],
  summary: "Database\nWhich one?",
} as const;

const sessionShown = (status: string) => ({
  method: "session.show",
  session: {
    createdAt: "2026-10-03T11:00:00.000Z",
    executor: { connectionId: "connection_codex", kind: "codex-cli" },
    id: "session_01",
    projectId: "project_app",
    revision: "1",
    schemaVersion: 4,
    state: "running",
    status,
    updatedAt: "2026-10-03T12:00:00.000Z",
    workspaceId: "workspace_01",
    workspaceRevision: "1",
  },
});

const resolved = (input: {
  readonly approval: typeof batch | typeof pending | typeof question;
  readonly commandId: string;
  readonly resolution: Record<string, unknown> & { readonly actorId?: string };
  readonly status: string;
}) => ({
  approval: {
    ...input.approval,
    resolution: {
      actorId: "actor_local_user",
      resolvedAt: "2026-10-03T12:01:00.000Z",
      ...input.resolution,
    },
    revision: "2",
    status: input.status,
  },
  commandId: input.commandId,
  delivery: "new",
  method: "approval.respond",
  receipt: {
    actorId: input.resolution.actorId ?? "actor_local_user",
    aggregateRevision: "2",
    commandId: input.commandId,
    createdAt: "2026-10-03T12:01:00.000Z",
    eventCursor: "5",
    method: "approval.respond",
    receiptId: "receipt_01",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "approval_01", type: "approval" },
    updatedAt: "2026-10-03T12:01:00.000Z",
  },
});

const methodOf = (payload: unknown): string =>
  typeof payload === "object" &&
  payload !== null &&
  "method" in payload &&
  typeof payload.method === "string"
    ? payload.method
    : "";

const fixture = (
  results: Readonly<Record<string, unknown>>,
  person?: { readonly reply: string },
  environment: readonly (readonly [string, string])[] = [],
) =>
  Effect.gen(function* () {
    const stdout = yield* Ref.make<readonly string[]>([]);
    const stderr = yield* Ref.make<readonly string[]>([]);
    const requests = yield* Ref.make<readonly unknown[]>([]);
    const io: CliIo = {
      ...(person === undefined
        ? {}
        : {
            interactive: true,
            prompt: () => Effect.succeed(person.reply),
          }),
      stderr: (text) => {
        Effect.runSync(Ref.update(stderr, (values) => [...values, text]));
      },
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
              payload: {
                ok: true as const,
                result:
                  results[
                    methodOf(envelope.payload)
                      .replace("approval.", "")
                      .replace("session.show", "sessionShow")
                  ],
              },
              protocolVersion: MAIA_PROTOCOL_VERSION,
            }),
          ),
        ),
    };
    const principals = yield* Ref.make<readonly (string | undefined)[]>([]);
    const connector: CliNodeConnector = (options) =>
      Ref.update(principals, (values) => [...values, options.principal]).pipe(
        Effect.as(scriptedConnection(transport)),
      );
    // A scripted `reference.resolve` answer sends name lookups through the recorded transport too.
    const operations = makeCliNodeOperations({
      connector,
      discoveryOptions: {},
    });
    const cli = makeCli(
      scriptedDependencies(connector, {
        ...NO_REMOTE_NODES,
        ...(results["reference.resolve"] === undefined
          ? {}
          : { call: makeCallClient(operations).call }),
      }),
    );
    return {
      principals,
      requests,
      run: (argv: readonly string[]) =>
        cli(argv, "0.0.0", io).pipe(
          Effect.provide(testEnvironment(environment)),
        ),
      stderr,
      stdout,
    };
  });

const shown = { approval: pending, method: "approval.show" };

void test("approvals list maps its filters to one SDK operation and prints each request in full", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const output = yield* fixture({
        list: { items: [pending], method: "approval.list" },
      });
      assert.equal(
        yield* output.run([
          "session",
          "approval",
          "list",
          "--session",
          "session_01",
          "--all",
          "--limit",
          "5",
        ]),
        0,
      );
      assert.deepEqual(yield* Ref.get(output.requests), [
        {
          method: "approval.list",
          parameters: { limit: 5, pendingOnly: false, sessionId: "session_01" },
        },
      ]);
      assert.equal(
        (yield* Ref.get(output.stdout)).join(""),
        "approval_01\tcommand\tpending\tsession=session_01\tturn=turn_01\texpires=2026-10-03T12:10:00.000Z\n    touch /tmp/outside\n    (in /work)\n  reason: Writes outside the worktree.\n",
      );
    }),
  ));

void test("approve, deny and answer refuse anyone who is not a person at a terminal", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const output = yield* fixture({ show: shown });
      const codes = yield* Effect.forEach(
        [
          ["session", "approval", "approve", "approval_01"],
          ["session", "approval", "deny", "approval_01"],
          ["session", "approval", "answer", "approval_01", "--text", "yes"],
        ],
        (argv) => output.run(["--json", ...argv]),
      );
      assert.deepEqual(codes, [77, 77, 77]);
      assert.deepEqual(yield* Ref.get(output.requests), []);
      const stderr = (yield* Ref.get(output.stderr)).join("");
      assert.match(stderr, /Only a person can approve/u);
      assert.match(stderr, /"code":"permission_denied"/u);
      assert.doesNotMatch(stderr, /"usage"/u);
    }),
  ));

void test("approve shows the exact request, asks the person and binds the answer to its digest", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const responded = resolved({
        approval: pending,
        commandId: "command_ok",
        resolution: { forSession: true },
        status: "approved",
      });
      const output = yield* fixture(
        { respond: responded, show: shown },
        { reply: "y" },
      );
      assert.equal(
        yield* output.run([
          "--json",
          "session",
          "approval",
          "approve",
          "approval_01",
          "--for-session",
          "--command-id",
          "command_ok",
        ]),
        0,
      );
      assert.deepEqual(yield* Ref.get(output.requests), [
        { method: "approval.show", parameters: { approvalId: "approval_01" } },
        {
          method: "approval.respond",
          parameters: {
            approvalId: "approval_01",
            commandId: "command_ok",
            decision: "approve_for_session",
            requestDigest: digest,
          },
        },
      ]);
      assert.match(
        (yield* Ref.get(output.stderr)).join(""),
        /touch \/tmp\/outside/u,
      );
    }),
  ));

void test("approve without a yes sends no decision", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const output = yield* fixture({ show: shown }, { reply: "" });
      assert.notEqual(
        yield* output.run(["session", "approval", "approve", "approval_01"]),
        0,
      );
      assert.deepEqual(yield* Ref.get(output.requests), [
        { method: "approval.show", parameters: { approvalId: "approval_01" } },
      ]);
    }),
  ));

void test("deny sends the reason and answer sends an option's label", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const denied = yield* fixture(
        {
          respond: resolved({
            approval: pending,
            commandId: "command_deny",
            resolution: { reason: "Not now." },
            status: "denied",
          }),
          show: shown,
        },
        { reply: "" },
      );
      assert.equal(
        yield* denied.run([
          "--json",
          "session",
          "approval",
          "deny",
          "approval_01",
          "--reason",
          "Not now.",
          "--command-id",
          "command_deny",
        ]),
        0,
      );
      assert.deepEqual((yield* Ref.get(denied.requests))[1], {
        method: "approval.respond",
        parameters: {
          approvalId: "approval_01",
          commandId: "command_deny",
          decision: "deny",
          reason: "Not now.",
          requestDigest: digest,
        },
      });
      const answered = yield* fixture(
        {
          respond: resolved({
            approval: question,
            commandId: "command_answer",
            resolution: { answer: "SQLite" },
            status: "answered",
          }),
          show: { approval: question, method: "approval.show" },
        },
        { reply: "" },
      );
      assert.equal(
        yield* answered.run([
          "--json",
          "session",
          "approval",
          "answer",
          "approval_01",
          "--option",
          "option_2",
          "--command-id",
          "command_answer",
        ]),
        0,
      );
      assert.deepEqual((yield* Ref.get(answered.requests))[1], {
        method: "approval.respond",
        parameters: {
          answer: "SQLite",
          approvalId: "approval_01",
          commandId: "command_answer",
          decision: "answer",
          requestDigest: digest,
        },
      });
    }),
  ));

const batch = {
  ...pending,
  forSessionOffered: false,
  kind: "question",
  questions: [
    {
      options: [
        { description: "A server.", label: "Postgres", optionId: "option_1" },
        { description: "A file.", label: "SQLite", optionId: "option_2" },
      ],
      question: "Which store?",
    },
    { multiSelect: true, question: "Which checks run?" },
  ],
  summary: "Which store?\n\nWhich checks run?",
} as const;

const answerArgv = (approval: string, answers: string) => [
  "--json",
  "session",
  "approval",
  "answer",
  approval,
  "--answers",
  answers,
  "--command-id",
  "command_batch",
];

void test("answer --answers sends each question's labels with the one text they read as (TP-11)", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const answered = yield* fixture(
        {
          respond: resolved({
            approval: batch,
            commandId: "command_batch",
            resolution: { answer: "x", answers: [["SQLite"], ["Lint", "e2e"]] },
            status: "answered",
          }),
          show: { approval: batch, method: "approval.show" },
        },
        { reply: "" },
      );
      assert.equal(
        yield* answered.run(
          answerArgv("approval_01", '[["option_2"],["Lint","e2e"]]'),
        ),
        0,
      );
      assert.deepEqual((yield* Ref.get(answered.requests))[1], {
        method: "approval.respond",
        parameters: {
          answer: "Which store?\nSQLite\n\nWhich checks run?\nLint, e2e",
          answers: [["SQLite"], ["Lint", "e2e"]],
          approvalId: "approval_01",
          commandId: "command_batch",
          decision: "answer",
          requestDigest: digest,
        },
      });
      assert.equal(yield* answered.run(answerArgv("approval_01", "Lint")), 64);
      const single = yield* fixture(
        { show: { approval: question, method: "approval.show" } },
        { reply: "" },
      );
      assert.equal(
        yield* single.run(answerArgv("approval_01", '[["yes"]]')),
        64,
      );
      assert.equal((yield* Ref.get(single.requests)).length, 1);
    }),
  ));

void test("answer --answers refuses an option ID the question does not offer", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const answered = yield* fixture(
        { show: { approval: batch, method: "approval.show" } },
        { reply: "" },
      );
      assert.equal(
        yield* answered.run(
          answerArgv("approval_01", '[["option_9"],["option_1"]]'),
        ),
        64,
      );
      assert.equal((yield* Ref.get(answered.requests)).length, 1);
      assert.match(
        (yield* Ref.get(answered.stderr)).join(""),
        /Question 1 offers no option 'option_9'/u,
      );
    }),
  ));

const SESSION_ENVIRONMENT = [
  ["MAIA_SESSION_CREDENTIAL", "session-credential"],
  ["MAIA_NODE_ORIGIN", "http://127.0.0.1:1"],
] as const;

void test("a Session credential answers without a terminal and still cannot approve or deny", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      // Past the terminal rule the call reaches the Session transport, which
      // has no Node behind this unreachable origin; the built Node test
      // covers the answered path.
      const answered = yield* fixture({}, undefined, SESSION_ENVIRONMENT);
      assert.equal(
        yield* answered.run([
          "session",
          "approval",
          "answer",
          "approval_01",
          "--text",
          "SQLite",
        ]),
        69,
      );
      const refused = yield* fixture(
        { show: shown },
        undefined,
        SESSION_ENVIRONMENT,
      );
      assert.deepEqual(
        [
          yield* refused.run(["session", "approval", "approve", "approval_01"]),
          yield* refused.run(["session", "approval", "deny", "approval_01"]),
        ],
        [77, 77],
      );
      assert.deepEqual(yield* Ref.get(refused.requests), []);
    }),
  ));

void test("--as-coordinator approves without a terminal or a prompt, as the coordinator principal", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const responded = resolved({
        approval: pending,
        commandId: "command_headless",
        resolution: { actorId: "coordinator:actor_local_user" },
        status: "approved",
      });
      const output = yield* fixture({ respond: responded, show: shown });
      assert.equal(
        yield* output.run([
          "--json",
          "session",
          "approval",
          "approve",
          "approval_01",
          "--as-coordinator",
          "--command-id",
          "command_headless",
        ]),
        0,
      );
      assert.deepEqual(yield* Ref.get(output.requests), [
        { method: "approval.show", parameters: { approvalId: "approval_01" } },
        {
          method: "approval.respond",
          parameters: {
            approvalId: "approval_01",
            commandId: "command_headless",
            decision: "approve",
            requestDigest: digest,
          },
        },
      ]);
      assert.deepEqual(yield* Ref.get(output.principals), [
        "coordinator",
        "coordinator",
      ]);
    }),
  ));

void test("--as-coordinator deny and answer also skip the terminal, and a person's command sends no principal", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const denying = yield* fixture({
        respond: resolved({
          approval: pending,
          commandId: "command_a",
          resolution: {
            actorId: "coordinator:actor_local_user",
            reason: "No.",
          },
          status: "denied",
        }),
        show: shown,
      });
      const answering = yield* fixture({
        respond: resolved({
          approval: question,
          commandId: "command_b",
          resolution: {
            actorId: "coordinator:actor_local_user",
            answer: "SQLite",
          },
          status: "answered",
        }),
        show: { approval: question, method: "approval.show" },
      });
      assert.equal(
        yield* denying.run([
          "--json",
          "session",
          "approval",
          "deny",
          "approval_01",
          "--as-coordinator",
          "--reason",
          "No.",
          "--command-id",
          "command_a",
        ]),
        0,
      );
      assert.equal(
        yield* answering.run([
          "--json",
          "session",
          "approval",
          "answer",
          "approval_01",
          "--as-coordinator",
          "--option",
          "option_2",
          "--command-id",
          "command_b",
        ]),
        0,
      );
      assert.equal(
        yield* denying.run(["session", "approval", "show", "approval_01"]),
        0,
      );
      assert.deepEqual(yield* Ref.get(denying.principals), [
        "coordinator",
        "coordinator",
        undefined,
      ]);
      assert.deepEqual(yield* Ref.get(answering.principals), [
        "coordinator",
        "coordinator",
      ]);
    }),
  ));

void test("session answer sends a question's option, and a literal approve is an answer", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const output = yield* fixture(
        {
          respond: resolved({
            approval: question,
            commandId: "command_answer",
            resolution: { answer: "approve" },
            status: "answered",
          }),
          sessionShow: sessionShown("question"),
          show: { approval: question, method: "approval.show" },
        },
        { reply: "" },
      );
      assert.equal(
        yield* output.run([
          "--json",
          "session",
          "answer",
          "session_01",
          "approve",
          "--prompt",
          "approval_01",
          "--command-id",
          "command_answer",
        ]),
        0,
      );
      assert.deepEqual(yield* Ref.get(output.requests), [
        { method: "session.show", parameters: { sessionId: "session_01" } },
        { method: "approval.show", parameters: { approvalId: "approval_01" } },
        {
          method: "approval.respond",
          parameters: {
            answer: "approve",
            approvalId: "approval_01",
            commandId: "command_answer",
            decision: "answer",
            requestDigest: digest,
          },
        },
      ]);
    }),
  ));

void test("session answer refuses a prompt that belongs to another Session and sends no answer", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const output = yield* fixture(
        {
          sessionShow: sessionShown("question"),
          show: { approval: question, method: "approval.show" },
        },
        { reply: "" },
      );
      assert.equal(
        yield* output.run([
          "session",
          "answer",
          "session_other",
          "SQLite",
          "--prompt",
          "approval_01",
        ]),
        64,
      );
      assert.match(
        (yield* Ref.get(output.stderr)).join(""),
        /Prompt 'approval_01' belongs to session_01, not session_other/u,
      );
      assert.deepEqual(
        (yield* Ref.get(output.requests)).map((request) => methodOf(request)),
        ["session.show", "approval.show"],
      );
    }),
  ));

void test("session answer needs the prompt the caller read and sends nothing without it", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const output = yield* fixture({}, { reply: "" });
      assert.equal(
        yield* output.run(["session", "answer", "session_01", "SQLite"]),
        64,
      );
      assert.match(
        (yield* Ref.get(output.stderr)).join(""),
        /Option '--prompt' is required/u,
      );
      assert.deepEqual(yield* Ref.get(output.requests), []);
    }),
  ));

void test("session answer to a command request takes approve or deny, and a person decides", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const wrong = yield* fixture(
        { sessionShow: sessionShown("approval"), show: shown },
        { reply: "y" },
      );
      assert.equal(
        yield* wrong.run([
          "session",
          "answer",
          "session_01",
          "SQLite",
          "--prompt",
          "approval_01",
        ]),
        64,
      );
      assert.match(
        (yield* Ref.get(wrong.stderr)).join(""),
        /takes 'approve' or 'deny'/u,
      );
      const noPerson = yield* fixture({
        sessionShow: sessionShown("approval"),
        show: shown,
      });
      assert.equal(
        yield* noPerson.run([
          "session",
          "answer",
          "session_01",
          "approve",
          "--prompt",
          "approval_01",
          "--json",
        ]),
        77,
      );
      const stderr = (yield* Ref.get(noPerson.stderr)).join("");
      assert.match(stderr, /"code":"permission_denied"/u);
      assert.match(
        stderr,
        /Only a person can answer: run 'maia session answer'/u,
      );
      assert.doesNotMatch(stderr, /"usage"/u);
      assert.deepEqual(yield* Ref.get(noPerson.requests), []);
    }),
  ));

void test("session answer refuses a script before it resolves a Session name, so no Node is asked", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const output = yield* fixture({
        ["reference.resolve"]: {
          id: "session_01",
          kind: "session",
          label: "my-session",
          match: "name",
          method: "reference.resolve",
          outcome: "resolved",
        },
        sessionShow: sessionShown("approval"),
        show: shown,
      });
      const argv = ["--json", "session", "answer", "my-session", "approve"];
      assert.equal(yield* output.run([...argv, "--prompt", "approval_01"]), 77);
      assert.match(
        (yield* Ref.get(output.stderr)).join(""),
        /"code":"permission_denied"/u,
      );
      assert.deepEqual(yield* Ref.get(output.requests), []);
    }),
  ));

void test("session answer refuses a Session whose status is unknown and sends no answer", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const output = yield* fixture(
        {
          sessionShow: sessionShown("unknown"),
          show: { approval: question, method: "approval.show" },
        },
        { reply: "" },
      );
      assert.equal(
        yield* output.run([
          "session",
          "answer",
          "session_01",
          "SQLite",
          "--prompt",
          "approval_01",
        ]),
        64,
      );
      assert.match(
        (yield* Ref.get(output.stderr)).join(""),
        /status is unknown; no answer was sent/u,
      );
      assert.deepEqual(
        (yield* Ref.get(output.requests)).map((request) => methodOf(request)),
        ["session.show"],
      );
    }),
  ));
