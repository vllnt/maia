import assert from "node:assert/strict";
import test from "node:test";

import { SESSION_DEFAULT_STALE_ERROR_CODE } from "@maiaos/sdk";
import { Effect } from "effect";

import type { CliDependencies, CliIo } from "../index.js";
import { makeTestCli, unexpected } from "../testing/cli.js";
import {
  absentNodeConnector,
  answeringTransport,
  exactReference,
  NO_REMOTE_NODES,
  scriptedCall,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
} from "../testing/scripted-node.js";

import { formatMergedSessions, formatSessionList } from "./output/index.js";
import { runInRepository } from "./testing/defaults.js";
import { observed } from "./testing/observation.js";
import { finishedTurn, reached, waiting } from "./testing/wait.js";

const makeDependencies = (
  overrides: Partial<CliDependencies> = {},
): CliDependencies => ({
  acknowledgeRunDelivery: unexpected,
  acquireTerminalController: unexpected,
  attachWorkspaceRepository: unexpected,
  cancelRunQuestion: unexpected,
  checkRunInbox: unexpected,
  closeTerminal: unexpected,
  createRun: unexpected,
  createSession: unexpected,
  createTerminal: unexpected,
  getReceipt: unexpected,
  interruptTurn: unexpected,
  listProjectContext: unexpected,
  listProjects: unexpected,
  listReceipts: unexpected,
  listRuns: unexpected,
  listSessionEvents: unexpected,
  listSessions: unexpected,
  listTasks: unexpected,
  listTerminalEvents: unexpected,
  listTerminals: unexpected,
  listWorkspaces: unexpected,
  openRunQuestion: unexpected,
  readStatus: unexpected,
  readTerminal: unexpected,
  recordProjectContext: unexpected,
  registerProject: unexpected,
  releaseTerminalController: unexpected,
  replyRunQuestion: unexpected,
  requestTerminalController: unexpected,
  resizeTerminal: unexpected,
  sendTurn: unexpected,
  settleRunDispatchTerminal: unexpected,
  showCurrentContext: unexpected,
  showDispatch: unexpected,
  showProject: unexpected,
  showProjectContext: unexpected,
  showRun: unexpected,
  showSession: unexpected,
  showTask: unexpected,
  showTerminal: unexpected,
  showTerminalControllerRequest: unexpected,
  showTurn: unexpected,
  showWorkspace: unexpected,
  signalTerminal: unexpected,
  startSession: unexpected,
  writeTerminalInput: unexpected,
  ...overrides,
});

const createIo = (stdin?: CliIo["stdin"]) => {
  const stderr: string[] = [];
  const stdout: string[] = [];
  const io: CliIo = {
    stderr: (text) => stderr.push(text),
    ...(stdin === undefined ? {} : { stdin }),
    stdout: (text) => stdout.push(text),
  };
  return { io, stderr, stdout };
};

const createdAt = "2026-08-10T08:00:00.000Z";
const session = {
  createdAt,
  id: "session_01",
  projectId: "project_01",
  revision: "1",
  schemaVersion: 4,
  state: "idle",
  updatedAt: createdAt,
  workspaceId: "workspace_01",
  workspaceRevision: "2",
} as const;
const receipt = {
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId: "command_01",
  createdAt,
  eventCursor: "8",
  method: "session.create",
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: session.id, type: "session" },
  updatedAt: createdAt,
} as const;

const definitionRef = {
  contentDigest: `sha256:${"a".repeat(64)}`,
  key: "ordinary-assistant",
  version: "v1.2",
};

const grantInput = {
  commandId: "grant_01",
  definitionRef,
  expectedSessionRevision: "2",
  expectedWorkspaceRevision: "1",
  operationIds: ["session.list", "session.show"],
  sessionId: "session_01",
  workspaceId: "workspace_01",
} as const;
const grantConfirmation = {
  ...grantInput,
  inputDigest: `sha256:${"b".repeat(64)}`,
  proof: "p".repeat(43),
};
const grantPreview = {
  ...grantConfirmation,
  actorId: receipt.actorId,
  expiresAt: "2026-08-10T08:02:00.000Z",
  issuedAt: createdAt,
  method: "session.agent-permission.preview",
} as const;
const grantResult = {
  delivery: "new",
  grant: {
    ...grantInput,
    actorId: receipt.actorId,
    grantedAt: createdAt,
    inputDigest: grantConfirmation.inputDigest,
    revision: "1",
  },
  method: "session.agent-permission.confirm",
  receipt: {
    ...receipt,
    commandId: grantInput.commandId,
    method: "session.agent-permission.confirm",
    target: { id: grantInput.sessionId, type: "session-agent-permission" },
  },
} as const;

void test("grant CLI preserves bounded stdin and exact preview/confirm JSON; human output omits proof", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      let calls = 0;
      const cli = makeTestCli(
        makeDependencies({
          confirmAgentPermission: (input) =>
            Effect.sync(() => {
              calls += 1;
              assert.deepEqual(input, grantConfirmation);
              return { ok: true as const, value: grantResult };
            }),
          previewAgentPermission: (input) =>
            Effect.sync(() => {
              calls += 1;
              assert.deepEqual(input, grantInput);
              return { ok: true as const, value: grantPreview };
            }),
        }),
      );
      yield* Effect.forEach(["preview", "confirm"] as const, (action) =>
        Effect.forEach([false, true], (json) =>
          Effect.gen(function* () {
            const capture = createIo((options) =>
              Effect.sync(() => {
                assert.deepEqual(
                  options,
                  action === "preview"
                    ? {
                        label: "Agent permission input",
                        maxBytes: 8192,
                        maxChunks: 32,
                      }
                    : { label: "preview", maxBytes: 65_536, maxChunks: 256 },
                );
                return JSON.stringify(
                  action === "preview" ? grantInput : grantConfirmation,
                );
              }),
            );
            const code = yield* Effect.promise(() =>
              cli(
                [
                  "session",
                  "agent-permission",
                  "set",
                  ...(action === "preview"
                    ? ["--input-stdin", "--dry-run"]
                    : ["--confirm-stdin"]),
                  ...(json ? ["--json"] : []),
                ],
                "0.0.0",
                capture.io,
              ),
            );
            assert.equal(code, 0);
            assert.deepEqual(capture.stderr, []);
            const output = capture.stdout.join("");
            if (json)
              assert.deepEqual(
                JSON.parse(output).result.result,
                action === "preview" ? grantPreview : grantResult,
              );
            if (!json || action === "confirm")
              assert.equal(output.includes(grantConfirmation.proof), false);
          }),
        ),
      );
      assert.equal(calls, 4);
    }),
  ));

void test("grant CLI rejects malformed stdin and authority before calling the SDK without leaking proof", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      let calls = 0;
      const cli = makeTestCli(
        makeDependencies({
          confirmAgentPermission: () =>
            Effect.sync(() => {
              calls += 1;
              return { ok: true as const, value: grantResult };
            }),
          previewAgentPermission: () =>
            Effect.sync(() => {
              calls += 1;
              return { ok: true as const, value: grantPreview };
            }),
        }),
      );
      yield* Effect.forEach(
        [
          ["preview", "{", ["--input-stdin", "--dry-run"]],
          [
            "preview",
            JSON.stringify({
              ...grantInput,
              actorId: "caller",
              proof: grantConfirmation.proof,
            }),
            ["--input-stdin", "--dry-run"],
          ],
          [
            "preview",
            JSON.stringify({
              ...grantInput,
              operationIds: ["session.agent-permission.confirm"],
            }),
            ["--input-stdin", "--dry-run"],
          ],
          ["confirm", JSON.stringify(grantInput), ["--confirm-stdin"]],
          [
            "confirm",
            JSON.stringify({ ...grantConfirmation, proof: "invalid" }),
            ["--confirm-stdin"],
          ],
          ["confirm", JSON.stringify(grantConfirmation), []],
          [
            "confirm",
            JSON.stringify(grantConfirmation),
            ["--confirm-stdin", "--yes"],
          ],
          [
            "confirm",
            JSON.stringify(grantConfirmation),
            ["--confirm-stdin", "--dry-run"],
          ],
        ] as const,
        ([, text, flags]) =>
          Effect.gen(function* () {
            const capture = createIo(() => Effect.succeed(text));
            const code = yield* Effect.promise(() =>
              cli(
                ["session", "agent-permission", "set", ...flags, "--json"],
                "0.0.0",
                capture.io,
              ),
            );
            assert.equal(code, 64);
            assert.deepEqual(capture.stdout, []);
            assert.equal(
              capture.stderr.join("").includes(grantConfirmation.proof),
              false,
            );
          }),
      );
      assert.equal(calls, 0);
    }),
  ));

void test("preserves pinned selection and returned definition metadata", async () => {
  const capture = createIo();
  const cli = makeTestCli(
    makeDependencies({
      createSession: (input) => {
        assert.deepEqual(input, {
          commandId: receipt.commandId,
          definitionRef,
          workspaceId: session.workspaceId,
        });
        return Effect.succeed({
          ok: true,
          value: {
            delivery: "new",
            method: "session.create",
            receipt,
            session: { ...session, agentDefinitionRef: definitionRef },
          },
        });
      },
    }),
  );
  assert.equal(
    await cli(
      [
        "session",
        "create",
        "--workspace",
        session.workspaceId,
        "--command-id",
        receipt.commandId,
        "--agent-definition",
        definitionRef.key,
        "--agent-definition-version",
        definitionRef.version,
        "--agent-definition-digest",
        definitionRef.contentDigest,
        "--json",
      ],
      "0.0.0",
      capture.io,
    ),
    0,
  );
  assert.deepEqual(
    JSON.parse(capture.stdout.join("")).result.result.agentDefinitionRef,
    definitionRef,
  );
  assert.deepEqual(capture.stderr, []);
});

void test("lets the Node pick the account for an executor kind", async () => {
  const capture = createIo();
  const executor = {
    connectionId: "connection_codex_2",
    kind: "codex-cli",
  } as const;
  const cli = makeTestCli(
    makeDependencies({
      createSession: (input) => {
        assert.deepEqual(input, {
          commandId: receipt.commandId,
          executor: "codex-cli",
          workspaceId: session.workspaceId,
        });
        return Effect.succeed({
          ok: true,
          value: {
            delivery: "new",
            method: "session.create",
            receipt,
            session: { ...session, executor },
          },
        });
      },
    }),
  );
  assert.equal(
    await cli(
      [
        "session",
        "create",
        "--workspace",
        session.workspaceId,
        "--command-id",
        receipt.commandId,
        "--harness",
        "codex-cli",
        "--json",
      ],
      "0.0.0",
      capture.io,
    ),
    0,
  );
  assert.deepEqual(
    JSON.parse(capture.stdout.join("")).result.result.executor,
    executor,
  );
  const text = createIo();
  assert.equal(
    await cli(
      [
        "session",
        "create",
        "--workspace",
        session.workspaceId,
        "--command-id",
        receipt.commandId,
        "--harness",
        "codex-cli",
      ],
      "0.0.0",
      text.io,
    ),
    0,
  );
  assert.equal(
    text.stdout.join(""),
    `session: ${session.id}\naccount: connection_codex_2\nnext: maia session start ${session.id} --expected-revision 1 --wait\n`,
  );
  await Effect.runPromise(
    Effect.forEach(
      [
        ["--harness", "Gemini CLI"],
        ["--harness", "pi", "--model", "gpt-5"],
        [
          "--harness",
          "codex-cli",
          ...[
            ["--agent-definition", definitionRef.key],
            ["--agent-definition-version", definitionRef.version],
            ["--agent-definition-digest", definitionRef.contentDigest],
          ].flat(),
        ],
      ],
      (options) =>
        Effect.gen(function* () {
          const refused = createIo();
          const exitCode = yield* Effect.promise(() =>
            makeTestCli(makeDependencies())(
              [
                "session",
                "create",
                "--workspace",
                session.workspaceId,
                ...options,
                "--json",
              ],
              "0.0.0",
              refused.io,
            ),
          );
          assert.equal(exitCode, 64);
          assert.deepEqual(refused.stdout, []);
        }),
    ),
  );
});

void test("passes a well-formed executor id to the Node, which decides whether it is registered", async () => {
  const capture = createIo();
  const sent: unknown[] = [];
  const cli = makeTestCli(
    makeDependencies({
      createSession: (input) => {
        sent.push(input);
        return Effect.succeed({
          ok: true,
          value: {
            delivery: "new",
            method: "session.create",
            receipt,
            session,
          },
        });
      },
    }),
  );
  assert.equal(
    await cli(
      [
        "session",
        "create",
        "--workspace",
        session.workspaceId,
        "--command-id",
        receipt.commandId,
        "--harness",
        "test-echo",
        "--json",
      ],
      "0.0.0",
      capture.io,
    ),
    0,
  );
  assert.deepEqual(sent, [
    {
      commandId: receipt.commandId,
      executor: "test-echo",
      workspaceId: session.workspaceId,
    },
  ]);
});

/** Creates a Session on the connection a person names. */
const createOnConnection = (connection: string) => [
  "session",
  "create",
  "--workspace",
  session.workspaceId,
  "--connection",
  connection,
  "--json",
];

void test("session create --connection takes an account's name and sends its ID", async () => {
  const created: unknown[] = [];
  const resolved: unknown[] = [];
  const call = scriptedCall((payload) => {
    const exact = JSON.stringify(payload).includes('"kind":"workspace"')
      ? exactReference(payload)
      : undefined;
    if (exact !== undefined) return exact;
    resolved.push(payload);
    return JSON.stringify(payload).includes('"vercel"')
      ? {
          ok: true,
          result: {
            id: "connection_vercel",
            kind: "connection",
            label: "vercel",
            match: "name",
            method: "reference.resolve",
            outcome: "resolved",
          },
        }
      : {
          error: {
            code: "resource_not_found",
            message: "No Connection matches 'nobody'.",
            retryable: false,
          },
          ok: false,
        };
  });
  const cli = makeTestCli(
    makeDependencies({
      call,
      createSession: (input) => {
        created.push(input.connectionId);
        return Effect.succeed({
          ok: true,
          value: {
            delivery: "new",
            method: "session.create",
            receipt,
            session,
          },
        });
      },
    }),
  );
  const named = createIo();
  assert.equal(await cli(createOnConnection("vercel"), "0.0.0", named.io), 0);
  assert.deepEqual(JSON.parse(named.stdout.join("")).resolved, [
    {
      argument: "--connection",
      id: "connection_vercel",
      kind: "connection",
      label: "vercel",
      match: "name",
      reference: "vercel",
    },
  ]);
  const unknown = createIo();
  assert.equal(
    await cli(createOnConnection("nobody"), "0.0.0", unknown.io),
    66,
  );
  assert.match(unknown.stderr.join(""), /No Connection matches 'nobody'/u);
  assert.deepEqual(created, ["connection_vercel"]);
  assert.deepEqual(resolved, [
    {
      method: "reference.resolve",
      parameters: { kind: "connection", reference: "vercel" },
    },
    {
      method: "reference.resolve",
      parameters: { kind: "connection", reference: "nobody" },
    },
  ]);
});

void test("binds a gateway connection with the executor and model it serves", async () => {
  const capture = createIo();
  const executor = {
    connectionId: "connection_gateway",
    kind: "claude-code",
    model: "anthropic/claude-sonnet-4.5",
  } as const;
  const cli = makeTestCli(
    makeDependencies({
      createSession: (input) => {
        assert.deepEqual(input, {
          commandId: receipt.commandId,
          connectionId: executor.connectionId,
          executor: executor.kind,
          model: executor.model,
          workspaceId: session.workspaceId,
        });
        return Effect.succeed({
          ok: true,
          value: {
            delivery: "new",
            method: "session.create",
            receipt,
            session: { ...session, executor },
          },
        });
      },
    }),
  );
  assert.equal(
    await cli(
      [
        "session",
        "create",
        "--workspace",
        session.workspaceId,
        "--command-id",
        receipt.commandId,
        "--connection",
        executor.connectionId,
        "--harness",
        executor.kind,
        "--model",
        executor.model,
        "--json",
      ],
      "0.0.0",
      capture.io,
    ),
    0,
  );
  assert.deepEqual(
    JSON.parse(capture.stdout.join("")).result.result.executor,
    executor,
  );
});

void test("passes --effort with its executor to Session creation", async () => {
  const capture = createIo();
  const executor = {
    connectionId: "connection_codex_2",
    effort: "ultra",
    kind: "codex-cli",
  } as const;
  const cli = makeTestCli(
    makeDependencies({
      createSession: (input) => {
        assert.deepEqual(input, {
          commandId: receipt.commandId,
          effort: "ultra",
          executor: "codex-cli",
          workspaceId: session.workspaceId,
        });
        return Effect.succeed({
          ok: true,
          value: {
            delivery: "new",
            method: "session.create",
            receipt,
            session: { ...session, executor },
          },
        });
      },
    }),
  );
  assert.equal(
    await cli(
      [
        "session",
        "create",
        "--workspace",
        session.workspaceId,
        "--command-id",
        receipt.commandId,
        "--harness",
        "codex-cli",
        "--effort",
        "ultra",
        "--json",
      ],
      "0.0.0",
      capture.io,
    ),
    0,
  );
  assert.deepEqual(
    JSON.parse(capture.stdout.join("")).result.result.executor,
    executor,
  );
});

void test("refuses an unsupported or unplaced --effort before transport", async () => {
  const refusals = [
    [
      ["--harness", "claude-code", "--effort", "ultra"],
      /claude-code supports effort low, medium, high, xhigh, max/u,
    ],
    [
      ["--harness", "codex-cli", "--effort", "turbo"],
      /'--effort' must be low, medium, high, xhigh, max or ultra/u,
    ],
    [
      ["--harness", "codex-cli", "--effort", "Medium"],
      /'--effort' must be low, medium, high, xhigh, max or ultra/u,
    ],
    [
      ["--harness", "test-echo", "--effort", "high"],
      /The test-echo executor declares no effort levels\./u,
    ],
    [["--effort", "high"], /'--effort' needs '--connection' or '--harness'/u],
  ] as const;
  const results = await Promise.all(
    refusals.map(async ([options]) => {
      const refused = createIo();
      const exitCode = await makeTestCli(makeDependencies())(
        ["session", "create", "--workspace", session.workspaceId, ...options],
        "0.0.0",
        refused.io,
      );
      return {
        exitCode,
        stderr: refused.stderr.join(""),
        stdout: refused.stdout,
      };
    }),
  );
  results.forEach((result, index) => {
    assert.equal(result.exitCode, 64);
    assert.deepEqual(result.stdout, []);
    assert.match(result.stderr, refusals[index]?.[1] ?? /unreachable/u);
  });
});

void test("passes --model and --effort with a vendor executor kind to Session creation", async () => {
  const created = await Promise.all(
    (["claude-code", "codex-cli"] as const).map(async (kind) => {
      const capture = createIo();
      const seen: unknown[] = [];
      const executor = {
        connectionId: "connection_vendor",
        effort: "xhigh",
        kind,
        model: "vendor/model-1.5",
      } as const;
      const cli = makeTestCli(
        makeDependencies({
          createSession: (input) => {
            seen.push(input);
            return Effect.succeed({
              ok: true,
              value: {
                delivery: "new",
                method: "session.create",
                receipt,
                session: { ...session, executor },
              },
            });
          },
        }),
      );
      const exitCode = await cli(
        [
          "session",
          "create",
          "--workspace",
          session.workspaceId,
          "--command-id",
          receipt.commandId,
          "--harness",
          kind,
          "--model",
          "vendor/model-1.5",
          "--effort",
          "xhigh",
          "--json",
        ],
        "0.0.0",
        capture.io,
      );
      return {
        executor: JSON.parse(capture.stdout.join("")).result.result.executor,
        exitCode,
        expected: executor,
        seen,
      };
    }),
  );
  created.forEach(({ executor, exitCode, expected, seen }) => {
    assert.equal(exitCode, 0);
    assert.deepEqual(seen, [
      {
        commandId: receipt.commandId,
        effort: "xhigh",
        executor: expected.kind,
        model: "vendor/model-1.5",
        workspaceId: session.workspaceId,
      },
    ]);
    assert.deepEqual(executor, expected);
  });
});

void test("refuses a --model with no executor, one for a kind that takes none, or of a bad shape, before transport", async () => {
  const refusals = [
    [["--model", "m"], /'--model' needs '--connection' or '--harness'/u],
    [
      ["--harness", "test-echo", "--model", "m"],
      /test-echo executor takes no model/u,
    ],
    [
      ["--harness", "codex-cli", "--model", "bad model"],
      /'--model' must be a model id/u,
    ],
  ] as const;
  const results = await Promise.all(
    refusals.map(async ([options]) => {
      const refused = createIo();
      const exitCode = await makeTestCli(makeDependencies())(
        ["session", "create", "--workspace", session.workspaceId, ...options],
        "0.0.0",
        refused.io,
      );
      return { exitCode, stderr: refused.stderr.join("") };
    }),
  );
  results.forEach((result, index) => {
    assert.equal(result.exitCode, 64);
    assert.match(result.stderr, refusals[index]?.[1] ?? /unreachable/u);
  });
});

void test("passes --agent, which fixes the harness, with --base to Session creation", async () => {
  const agentId = `agent_${"a".repeat(32)}`;
  const capture = createIo();
  const cli = makeTestCli(
    makeDependencies({
      createSession: (input) => {
        assert.deepEqual(input, {
          agentId,
          baseRef: "main",
          commandId: receipt.commandId,
          workspaceId: session.workspaceId,
        });
        return Effect.succeed({
          ok: true,
          value: {
            delivery: "new",
            method: "session.create",
            receipt,
            session,
          },
        });
      },
    }),
  );
  assert.equal(
    await cli(
      [
        "session",
        "create",
        "--workspace",
        session.workspaceId,
        "--command-id",
        receipt.commandId,
        "--agent",
        agentId,
        "--base",
        "main",
        "--json",
      ],
      "0.0.0",
      capture.io,
    ),
    0,
  );
});

void test("treats --name as the title and refuses both", async () => {
  const titles: unknown[] = [];
  const cli = makeTestCli(
    makeDependencies({
      createSession: (input) => {
        titles.push(input.title);
        return Effect.succeed({
          ok: true,
          value: {
            delivery: "new",
            method: "session.create",
            receipt,
            session,
          },
        });
      },
    }),
  );
  const create = ["session", "create", "--workspace", session.workspaceId];
  assert.equal(
    await cli(
      [...create, "--harness", "codex-cli", "--name", "Fix build", "--json"],
      "0.0.0",
      createIo().io,
    ),
    0,
  );
  assert.deepEqual(titles, ["Fix build"]);
  const refused = createIo();
  assert.equal(
    await cli([...create, "--name", "a", "--title", "b"], "0.0.0", refused.io),
    64,
  );
  assert.deepEqual(titles, ["Fix build"]);
});

void test("session create --label sends the labels and refuses a malformed or repeated key", async () => {
  const sent: unknown[] = [];
  const cli = makeTestCli(
    makeDependencies({
      createSession: (input) => {
        sent.push(input.labels);
        return Effect.succeed({
          ok: true,
          value: {
            delivery: "new",
            method: "session.create",
            receipt,
            session: { ...session, labels: { lane: "e1", owner: "ci-bot" } },
          },
        });
      },
    }),
  );
  const create = ["session", "create", "--workspace", session.workspaceId];
  const labeled = createIo();
  assert.equal(
    await cli(
      [
        ...create,
        "--harness",
        "codex-cli",
        "--label",
        "owner=ci-bot",
        "--label",
        "lane=e1",
        "--json",
      ],
      "0.0.0",
      labeled.io,
    ),
    0,
  );
  assert.deepEqual(sent, [{ lane: "e1", owner: "ci-bot" }]);
  assert.deepEqual(JSON.parse(labeled.stdout.join("")).result.result.labels, {
    lane: "e1",
    owner: "ci-bot",
  });
  const refusals = await Promise.all(
    [
      ["--label", "owner"],
      ["--label", "=ci-bot"],
      ["--label", "owner=a", "--label", "owner=b"],
      ["--label", "goal=fix,owner=ci-bot"],
      ["--label=goal=fix,owner=ci-bot"],
      ["--label", "owner=ci-bot", "--from-file", "tasks.txt"],
    ].map((extra) => cli([...create, ...extra], "0.0.0", createIo().io)),
  );
  assert.deepEqual(refusals, [64, 64, 64, 64, 64, 64]);
  assert.equal(sent.length, 1);
});

void test("the session list shows each Session's labels and last change", () => {
  const text = formatSessionList({
    items: [{ ...session, labels: { lane: "e1", owner: "ci-bot" } }, session],
    method: "session.list",
  });
  assert.match(text, /LABELS +LAST ACTIVE\n/u);
  assert.match(text, /lane=e1,owner=ci-bot +2026-08-10T08:00:00\.000Z\n/u);
});

void test("a settled list ends each row with its reason, after the status", () => {
  const settled = {
    ...session,
    settledReason: "idle",
    status: "done",
  } as const;
  const text = formatSessionList({ items: [settled], method: "session.list" });
  assert.match(text, /STATUS .*LAST ACTIVE +SETTLED\n/u);
  assert.match(text, /done .*2026-08-10T08:00:00\.000Z +idle\n/u);
  const merged = formatMergedSessions({
    result: {
      items: [{ ...settled, node: "local" }],
      method: "session.list",
      nodes: [{ node: "local", reachability: "reachable" }],
    },
  });
  assert.match(merged, /LAST ACTIVE +SETTLED\n/u);
  assert.match(merged, /done .*2026-08-10T08:00:00\.000Z +idle\n/u);
});

void test("refuses --agent beside a selection the Agent definition already fixes", async () => {
  const agentId = `agent_${"a".repeat(32)}`;
  const withAgent = [
    ["--connection", "connection_codex_2"],
    ["--harness", "codex-cli"],
    ["--model", "gpt-5"],
    ["--effort", "high"],
    ["--agent-definition", definitionRef.key],
  ];
  const results = await Promise.all(
    withAgent.map(async (extra) => {
      const refused = createIo();
      const exitCode = await makeTestCli(makeDependencies())(
        [
          "session",
          "create",
          "--workspace",
          session.workspaceId,
          "--agent",
          agentId,
          ...extra,
        ],
        "0.0.0",
        refused.io,
      );
      return [exitCode, refused.stderr.join("").includes("'--agent'")];
    }),
  );
  assert.deepEqual(
    results,
    withAgent.map(() => [64, true]),
  );
});

void test("rejects partial, malformed, duplicate, and unknown selection flags before transport", async () => {
  const flags = [
    ["--agent-definition", definitionRef.key],
    ["--agent-definition-version", definitionRef.version],
    ["--agent-definition-digest", definitionRef.contentDigest],
  ];
  const partials = [1, 2, 3, 4, 5, 6].map((mask) =>
    flags.flatMap((flag, index) => ((mask & (1 << index)) === 0 ? [] : flag)),
  );
  const invalidValues = [
    ["--agent-definition", "../assistant"],
    ["--agent-definition-version", "1/2"],
    ["--agent-definition-digest", "latest"],
    ["--agent-definition-digest", `sha256:${"A".repeat(64)}`],
    ["--agent-definition-digest", "a".repeat(64)],
  ].map(([option, value]) =>
    flags.flatMap(
      ([name, original]) =>
        [name, name === option ? value : original] as string[],
    ),
  );
  await Effect.runPromise(
    Effect.forEach(
      [
        ...partials,
        ...invalidValues,
        [...flags.flat(), "--agent-definition", "other"],
        [...flags.flat(), "--agent-definition-unknown", "value"],
        ["--agent-definition"],
      ],
      (options) =>
        Effect.gen(function* () {
          const capture = createIo();
          const exitCode = yield* Effect.promise(() =>
            makeTestCli(makeDependencies())(
              [
                "session",
                "create",
                "--workspace",
                session.workspaceId,
                ...options,
                "--json",
              ],
              "0.0.0",
              capture.io,
            ),
          );
          assert.equal(exitCode, 64);
          assert.deepEqual(capture.stdout, []);
          assert.equal(
            JSON.parse(capture.stderr.join("")).error.code,
            "invalid_argument",
          );
        }),
    ),
  );
});

void test("parses compact durable session commands", async () => {
  let createInput: unknown;
  let eventInput: unknown;
  let startInput: unknown;
  const dependencies = makeDependencies({
    createSession: (input) => {
      createInput = input;
      return Effect.succeed({
        ok: true,
        value: {
          delivery: "new",
          method: "session.create",
          receipt,
          session,
        },
      });
    },
    listSessionEvents: (input) => {
      eventInput = input;
      return Effect.succeed({
        ok: true,
        value: {
          headSessionCursor: "1",
          items: [],
          method: "session.events.list",
          sessionId: session.id,
        },
      });
    },
    startSession: (input) => {
      startInput = input;
      return Effect.succeed({
        ok: true,
        value: {
          delivery: "new",
          method: "session.start",
          receipt: {
            ...receipt,
            aggregateRevision: "2",
            method: "session.start",
          },
          session: {
            ...session,
            revision: "2",
            state: "starting",
          },
        },
      });
    },
  });
  const cli = makeTestCli(dependencies);
  const createCapture = createIo();
  const piCreateCapture = createIo();
  const eventCapture = createIo();

  assert.equal(
    await cli(
      [
        "session",
        "create",
        "--workspace",
        session.workspaceId,
        "--command-id",
        receipt.commandId,
        "--json",
      ],
      "0.0.0",
      createCapture.io,
    ),
    0,
  );
  assert.deepEqual(createInput, {
    commandId: receipt.commandId,
    workspaceId: session.workspaceId,
  });
  assert.equal(
    JSON.parse(createCapture.stdout.join("")).result.result.sessionId,
    session.id,
  );

  assert.equal(
    await cli(
      [
        "session",
        "create",
        "--workspace",
        session.workspaceId,
        "--runtime",
        "pi",
      ],
      "0.0.0",
      piCreateCapture.io,
    ),
    64,
  );
  assert.match(piCreateCapture.stderr.join(""), /unknown option/u);

  assert.equal(
    await cli(
      [
        "session",
        "events",
        "list",
        "--session",
        session.id,
        "--after",
        "1",
        "--limit",
        "2",
      ],
      "0.0.0",
      eventCapture.io,
    ),
    0,
  );
  assert.deepEqual(eventInput, {
    afterSessionCursor: "1",
    limit: 2,
    sessionId: session.id,
  });

  const startCapture = createIo();
  assert.equal(
    await cli(
      [
        "session",
        "start",
        session.id,
        "--expected-revision",
        "1",
        "--command-id",
        "command_start_01",
        "--json",
      ],
      "0.0.0",
      startCapture.io,
    ),
    0,
  );
  assert.deepEqual(startInput, {
    commandId: "command_start_01",
    expectedRevision: "1",
    sessionId: session.id,
  });
  assert.deepEqual(JSON.parse(startCapture.stdout.join("")).result.result, {
    delivery: "new",
    receipt: {
      ...receipt,
      aggregateRevision: "2",
      method: "session.start",
    },
    revision: "2",
    sessionId: session.id,
    state: "starting",
  });
});

void test("routes explicit attached Session send, check, and ack", async () => {
  const calls: unknown[] = [];
  const message = {
    body: "hello from stdin",
    createdAt,
    digest: "a".repeat(64),
    id: "message_01",
    recipientSessionId: "session_recipient",
    schemaVersion: 1 as const,
    senderSessionId: "session_sender",
    subject: "subject",
    workspaceId: "workspace_01",
  };
  const mailboxReceipt = {
    ...receipt,
    aggregateRevision: "2",
    method: "session.message.send",
    target: { id: "mailbox_01", type: "session-mailbox" },
  };
  const pending = {
    attemptCount: 1,
    createdAt,
    firstCheckedAt: createdAt,
    id: "delivery_01",
    lastCheckedAt: createdAt,
    mailboxId: "mailbox_01",
    message,
    sequence: "1",
    state: "pending" as const,
  };
  const dependencies = makeDependencies({
    acknowledgeAttachedSessionDelivery: (input) => {
      calls.push(input);
      return Effect.succeed({
        ok: true,
        value: {
          delivery: "new",
          deliveryRecord: {
            ...pending,
            acknowledgedAt: createdAt,
            acknowledgingSessionId: "session_recipient",
            state: "acknowledged",
          },
          mailboxId: "mailbox_01",
          mailboxRevision: "3",
          method: "session.inbox.ack",
          receipt: {
            ...mailboxReceipt,
            aggregateRevision: "3",
            commandId: "command_ack",
            method: "session.inbox.ack",
          },
        },
      });
    },
    checkAttachedSessionInbox: (input) => {
      calls.push(input);
      return Effect.succeed({
        ok: true,
        value: {
          content: "untrusted_peer",
          deliveries: [pending],
          mailbox: {
            contentBytes: "23",
            createdAt,
            deliveryCount: "1",
            id: "mailbox_01",
            revision: "2",
            schemaVersion: 1,
            sessionId: "session_recipient",
            updatedAt: createdAt,
            workspaceId: "workspace_01",
          },
          method: "session.inbox.check",
        },
      });
    },
    sendAttachedSessionMessage: (input) => {
      calls.push(input);
      return Effect.succeed({
        ok: true,
        value: {
          delivery: "new",
          deliveryId: pending.id,
          mailboxId: pending.mailboxId,
          message,
          method: "session.message.send",
          receipt: mailboxReceipt,
          sequence: pending.sequence,
        },
      });
    },
  });
  const cli = makeTestCli(dependencies);
  const sendCapture = createIo(() => Effect.succeed(message.body));
  assert.equal(
    await cli(
      [
        "session",
        "message",
        "send",
        "--session",
        message.recipientSessionId,
        "--attached",
        "--subject",
        message.subject,
        "--body-stdin",
        "--command-id",
        receipt.commandId,
        "--json",
      ],
      "0.0.0",
      sendCapture.io,
    ),
    0,
  );
  assert.doesNotMatch(sendCapture.stdout.join(""), /hello from stdin/u);
  assert.equal(
    await cli(
      ["session", "inbox", "check", "--attached", "--limit", "16", "--json"],
      "0.0.0",
      createIo().io,
    ),
    0,
  );
  assert.equal(
    await cli(
      [
        "session",
        "inbox",
        "ack",
        pending.id,
        "--attached",
        "--expected-mailbox-revision",
        "2",
        "--command-id",
        "command_ack",
        "--json",
      ],
      "0.0.0",
      createIo().io,
    ),
    0,
  );
  assert.deepEqual(calls, [
    {
      body: message.body,
      commandId: receipt.commandId,
      recipientSessionId: message.recipientSessionId,
      subject: message.subject,
    },
    { limit: 16 },
    {
      commandId: "command_ack",
      deliveryId: pending.id,
      expectedMailboxRevision: "2",
    },
  ]);
});

void test("rejects attached Session identity overrides before I/O", async () => {
  let calls = 0;
  const cli = makeTestCli(
    makeDependencies({
      checkAttachedSessionInbox: () => {
        calls += 1;
        return unexpected();
      },
      sendAttachedSessionMessage: () => {
        calls += 1;
        return unexpected();
      },
    }),
  );
  const outcomes = await Promise.all(
    [
      ["session", "inbox", "check", "--limit", "1"],
      ["session", "inbox", "check", "--attached", "--sender", "session_fake"],
      [
        "session",
        "message",
        "send",
        "--session",
        "session_recipient",
        "--attached",
        "--subject",
        "subject",
        "--body-stdin",
        "--workspace",
        "workspace_fake",
      ],
    ].map((arguments_) =>
      cli([...arguments_, "--json"], "0.0.0", createIo().io),
    ),
  );
  assert.deepEqual(outcomes, [64, 64, 64]);
  assert.equal(calls, 0);
});

void test("rejects unsupported runtime and cursor input before I/O", async () => {
  let calls = 0;
  const dependencies = makeDependencies({
    createSession: () => {
      calls += 1;
      return unexpected();
    },
    listSessionEvents: () => {
      calls += 1;
      return unexpected();
    },
    startSession: () => {
      calls += 1;
      return unexpected();
    },
  });
  const cli = makeTestCli(dependencies);
  const runtimeCapture = createIo();
  const cursorCapture = createIo();

  assert.equal(
    await cli(
      [
        "session",
        "create",
        "--workspace",
        "workspace_01",
        "--runtime",
        "pi",
        "--json",
      ],
      "0.0.0",
      runtimeCapture.io,
    ),
    64,
  );
  assert.equal(
    await cli(
      [
        "session",
        "create",
        "--workspace",
        "workspace_01",
        "--runtime",
        "codex",
        "--profile",
        "pi-rpc",
        "--json",
      ],
      "0.0.0",
      runtimeCapture.io,
    ),
    64,
  );
  assert.equal(
    await cli(
      [
        "session",
        "events",
        "list",
        "--session",
        "session_01",
        "--after",
        "9223372036854775808",
        "--json",
      ],
      "0.0.0",
      cursorCapture.io,
    ),
    64,
  );
  assert.equal(
    await cli(
      [
        "session",
        "start",
        "session_01",
        "--expected-revision",
        "9223372036854775808",
        "--json",
      ],
      "0.0.0",
      createIo().io,
    ),
    64,
  );
  assert.equal(calls, 0);
});

const lifecycleResult = <TMethod extends "session.resume" | "session.stop">(
  method: TMethod,
) => ({
  delivery: "new" as const,
  method,
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "8",
    commandId: "command_lifecycle",
    createdAt: "2026-09-30T08:00:00.000Z",
    eventCursor: "40",
    method,
    receiptId: "receipt_lifecycle",
    schemaVersion: 1 as const,
    state: "succeeded" as const,
    target: { id: "session_a", type: "session" },
    updatedAt: "2026-09-30T08:00:00.000Z",
  },
  session: {
    createdAt: "2026-09-30T07:00:00.000Z",
    id: "session_a",
    projectId: "project_a",
    revision: "8",
    schemaVersion: 4 as const,
    state:
      method === "session.stop"
        ? ("stopped" as const)
        : ("recovering" as const),
    updatedAt: "2026-09-30T08:00:00.000Z",
    workspaceId: "workspace_a",
    workspaceRevision: "1",
  },
});

const runLifecycle = async (argv: readonly string[]) => {
  const calls: (readonly [string, unknown])[] = [];
  const output: string[] = [];
  const dependencies = scriptedDependencies(absentNodeConnector, {
    ...NO_REMOTE_NODES,
    resumeSession: (input) =>
      Effect.sync(() => {
        calls.push(["resume", input]);
        return {
          ok: true as const,
          value: lifecycleResult("session.resume"),
        };
      }),
    stopSession: (input) =>
      Effect.sync(() => {
        calls.push(["stop", input]);
        return {
          ok: true as const,
          value: lifecycleResult("session.stop"),
        };
      }),
  });
  const io: CliIo = {
    stderr: (text) => output.push(text),
    stdout: (text) => output.push(text),
  };
  const code = await makeTestCli(dependencies)(argv, "0.0.0", io);
  return { calls, code, output: output.join("") };
};

void test("session stop and resume send the exact compare-and-set input", async () => {
  const stopped = await runLifecycle([
    "session",
    "stop",
    "session_a",
    "--expected-revision",
    "7",
    "--command-id",
    "command_stop",
  ]);
  const resumed = await runLifecycle([
    "--json",
    "session",
    "resume",
    "session_a",
    "--expected-revision",
    "8",
  ]);
  assert.equal(stopped.code, 0);
  assert.deepEqual(stopped.calls, [
    [
      "stop",
      {
        commandId: "command_stop",
        expectedRevision: "7",
        sessionId: "session_a",
      },
    ],
  ]);
  assert.equal(
    stopped.output,
    "session:  session_a\nstate:    stopped\nrevision: 8\n",
  );
  assert.equal(resumed.code, 0);
  assert.deepEqual(resumed.calls, [
    ["resume", { expectedRevision: "8", sessionId: "session_a" }],
  ]);
  assert.deepEqual(JSON.parse(resumed.output).result, {
    command: "session.resume",
    result: {
      delivery: "new",
      receipt: lifecycleResult("session.resume").receipt,
      revision: "8",
      sessionId: "session_a",
      state: "recovering",
    },
  });
});

void test("session stop and resume require a Session and its revision", async () => {
  const results = await Promise.all([
    runLifecycle(["session", "stop", "session_a"]),
    runLifecycle(["session", "resume", "--expected-revision", "3"]),
  ]);
  assert.deepEqual(
    results.map((result) => [result.code, result.calls.length]),
    [
      [64, 0],
      [64, 0],
    ],
  );
});

const runObserve = async (argv: readonly string[]) => {
  const calls: unknown[] = [];
  const stdout: string[] = [];
  const dependencies = scriptedDependencies(absentNodeConnector, {
    ...NO_REMOTE_NODES,
    observeSessions: (input) =>
      Effect.sync(() => {
        calls.push(input);
        return { ok: true as const, value: observed };
      }),
  });
  const io: CliIo = {
    stderr: (text) => stdout.push(text),
    stdout: (text) => stdout.push(text),
  };
  const code = await makeTestCli(dependencies)(argv, "0.0.0", io);
  return { calls, code, output: stdout.join("") };
};

void test("session observe sends every live Session or the named ids", async () => {
  const all = await runObserve(["session", "observe"]);
  const named = await runObserve([
    "--json",
    "session",
    "observe",
    "session_live",
    "session_parked",
    "--stall-after",
    "60s",
  ]);
  assert.equal(all.code, 0);
  assert.deepEqual(all.calls, [{}]);
  assert.deepEqual(named.calls, [
    { sessionIds: ["session_live", "session_parked"], stallAfterSeconds: 60 },
  ]);
  assert.deepEqual(JSON.parse(named.output), {
    ok: true,
    result: { command: "session.observe", result: observed },
  });
});

void test("session observe rejects a stall window outside its bounds before any request", async () => {
  const invalid = ["9", "86401", "1.5", "abc", "0"];
  const results = await Promise.all(
    invalid.map((value) =>
      runObserve(["session", "observe", "--stall-after", value]),
    ),
  );
  assert.deepEqual(
    results.map((result) => [result.code === 0, result.calls.length]),
    invalid.map(() => [false, 0]),
  );
});

void test("session create --role reaches the Node; another role is refused before it", async () => {
  const requests: unknown[] = [];
  const cli = makeTestCli(
    scriptedDependencies(
      scriptedConnector(
        scriptedConnection(
          answeringTransport(
            {
              delivery: "new",
              method: "session.create",
              receipt,
              session,
            },
            requests,
          ),
        ),
      ),
      NO_REMOTE_NODES,
    ),
  );
  const created = createIo();
  assert.equal(
    await cli(
      [
        "--json",
        "session",
        "create",
        "--workspace",
        session.workspaceId,
        "--command-id",
        receipt.commandId,
        "--role",
        "orchestrator",
      ],
      "0.0.0",
      created.io,
    ),
    0,
  );
  assert.deepEqual(requests, [
    {
      method: "session.create",
      parameters: {
        commandId: receipt.commandId,
        expectedRevision: "0",
        role: "orchestrator",
        workspaceId: session.workspaceId,
      },
    },
  ]);
  const refused = createIo();
  assert.equal(
    await cli(
      [
        "--json",
        "session",
        "create",
        "--workspace",
        session.workspaceId,
        "--role",
        "admin",
      ],
      "0.0.0",
      refused.io,
    ),
    64,
  );
  assert.equal(requests.length, 1);
});

const runList = async (argv: readonly string[]) => {
  const calls: unknown[] = [];
  const out: string[] = [];
  const dependencies = scriptedDependencies(absentNodeConnector, {
    ...NO_REMOTE_NODES,
    listSessions: (input) =>
      Effect.sync(() => {
        calls.push(input);
        return {
          ok: true as const,
          value: {
            attention: [
              { attention: "failed" as const, sessionId: "session_01" },
            ],
            items: [
              { ...session, state: "failed" as const },
              { ...session, id: "session_02" },
            ],
            method: "session.list" as const,
          },
        };
      }),
  });
  const io: CliIo = {
    stderr: (text) => out.push(text),
    stdout: (text) => out.push(text),
  };
  const code = await makeTestCli(dependencies)(argv, "0.0.0", io);
  return { calls, code, output: out.join("") };
};

void test("session list --label sends every label and refuses a malformed or comma-joined one", async () => {
  const labeled = await runList([
    "session",
    "list",
    "--all",
    "--label",
    "owner=ana",
    "--label",
    "lane=main",
  ]);
  assert.equal(labeled.code, 0);
  assert.deepEqual(labeled.calls, [
    { afterCursor: "0", labels: { lane: "main", owner: "ana" }, limit: 20 },
  ]);
  const refusals = await Promise.all(
    [
      ["--label", "owner"],
      ["--label", "owner=a,lane=b"],
    ].map((extra) => runList(["session", "list", "--all", ...extra])),
  );
  assert.deepEqual(
    refusals.map(({ calls, code }) => [code, calls.length]),
    [
      [64, 0],
      [64, 0],
    ],
  );
});

void test("session list --parent sends the parent's ID, alone or with a Project, and refuses a missing one", async () => {
  const children = await runList([
    "session",
    "list",
    "--all",
    "--parent",
    "session_parent",
  ]);
  assert.equal(children.code, 0);
  assert.deepEqual(children.calls, [
    { afterCursor: "0", limit: 20, parentSessionId: "session_parent" },
  ]);
  const scoped = await runList([
    "session",
    "list",
    "--project",
    "project_01",
    "--parent",
    "session_parent",
  ]);
  assert.deepEqual(scoped.calls, [
    {
      afterCursor: "0",
      limit: 20,
      parentSessionId: "session_parent",
      projectId: "project_01",
    },
  ]);
  const plain = await runList(["session", "list", "--all"]);
  assert.deepEqual(plain.calls, [{ afterCursor: "0", limit: 20 }]);
  const missing = await runList(["session", "list", "--all", "--parent"]);
  assert.deepEqual([missing.code, missing.calls.length], [64, 0]);
});

void test("session list --settled sends the filter and the idle time, and refuses an idle time without it", async () => {
  const settled = await runList([
    "session",
    "list",
    "--all",
    "--settled",
    "--idle-for",
    "2h",
  ]);
  assert.equal(settled.code, 0);
  assert.deepEqual(settled.calls, [
    { afterCursor: "0", idleForSeconds: 7200, limit: 20, settled: true },
  ]);
  const plain = await runList(["session", "list", "--all", "--settled"]);
  assert.deepEqual(plain.calls, [
    { afterCursor: "0", limit: 20, settled: true },
  ]);
  const refusals = await Promise.all(
    [
      ["--idle-for", "2h"],
      ["--settled", "--idle-for", "soon"],
      ["--settled", "--idle-for", "721h"],
    ].map((extra) => runList(["session", "list", "--all", ...extra])),
  );
  assert.deepEqual(
    refusals.map(({ calls, code }) => [code, calls.length]),
    [
      [64, 0],
      [64, 0],
      [64, 0],
    ],
  );
});

void test("session list --all filters the whole Node by state and attention and prints the attention column", async () => {
  const all = await runList([
    "session",
    "list",
    "--all",
    "--state",
    "failed,running",
    "--attention",
    "--limit",
    "20",
  ]);
  assert.equal(all.code, 0);
  assert.deepEqual(all.calls, [
    {
      afterCursor: "0",
      attention: true,
      limit: 20,
      states: ["failed", "running"],
    },
  ]);
  assert.equal(
    all.output,
    "SESSION     STATE   ACTIVITY  STATUS  WORKSPACE     ATTENTION  CONTAINMENT  TITLE  LABELS  LAST ACTIVE\nsession_01  failed  -         -       workspace_01  failed     -            -      -       2026-08-10T08:00:00.000Z\nsession_02  idle    -         -       workspace_01  -          -            -      -       2026-08-10T08:00:00.000Z\n",
  );
  const project = await runList(["session", "list", "--project", "project_01"]);
  assert.deepEqual(project.calls, [
    { afterCursor: "0", limit: 20, projectId: "project_01" },
  ]);
  const ambiguous = await Promise.all(
    [
      ["session", "list"],
      ["session", "list", "--all", "--project", "project_01"],
    ].map((argv) => runList(argv)),
  );
  assert.deepEqual(
    ambiguous.map((result) => [result.code, result.calls.length]),
    [
      [64, 0],
      [64, 0],
    ],
  );
});

const heldTask = (index: number) => ({
  claimedAt: `2026-08-10T08:0${String(index)}:00.000Z`,
  id: `task_0${String(index)}`,
  leaseExpiresAt: `2026-08-10T08:1${String(index)}:00.000Z`,
  state: "claimed" as const,
  title: `Task ${String(index)}`,
});
/** Sessions holding 0, 1 and 3 board tasks, the third with 2 more than listed. */
const holders = [
  { ...session, heldTaskCount: 0, heldTasks: [] },
  { ...session, heldTaskCount: 1, heldTasks: [heldTask(1)], id: "session_02" },
  {
    ...session,
    heldTaskCount: 5,
    heldTasks: [heldTask(4), heldTask(3), heldTask(2)],
    id: "session_03",
  },
];

const runHeld = async (argv: readonly string[]) => {
  const out: string[] = [];
  const dependencies = scriptedDependencies(absentNodeConnector, {
    ...NO_REMOTE_NODES,
    listSessions: () =>
      Effect.succeed({
        ok: true as const,
        value: { items: holders, method: "session.list" as const },
      }),
    showSession: (sessionId) =>
      Effect.succeed({
        ok: true as const,
        value: {
          method: "session.show" as const,
          session: holders.find((held) => held.id === sessionId) ?? session,
        },
      }),
  });
  const code = await makeTestCli(dependencies)(argv, "0.0.0", {
    stderr: (text) => out.push(text),
    stdout: (text) => out.push(text),
  });
  return { code, output: out.join("") };
};

void test("session list --project and session show print the board tasks each Session holds", async () => {
  const listed = await runHeld(["session", "list", "--project", "project_01"]);
  assert.equal(listed.code, 0);
  assert.equal(
    listed.output,
    [
      "SESSION     STATE  ACTIVITY  STATUS  WORKSPACE     ATTENTION  CONTAINMENT  TITLE  LABELS  LAST ACTIVE               HELD",
      "session_01  idle   -         -       workspace_01  -          -            -      -       2026-08-10T08:00:00.000Z  0",
      "session_02  idle   -         -       workspace_01  -          -            -      -       2026-08-10T08:00:00.000Z  1",
      "session_03  idle   -         -       workspace_01  -          -            -      -       2026-08-10T08:00:00.000Z  5",
      "",
      "SESSION     HELD TASK  STATE    CLAIMED                   LEASE UNTIL               TITLE",
      "session_02  task_01    claimed  2026-08-10T08:01:00.000Z  2026-08-10T08:11:00.000Z  Task 1",
      "session_03  task_04    claimed  2026-08-10T08:04:00.000Z  2026-08-10T08:14:00.000Z  Task 4",
      "session_03  task_03    claimed  2026-08-10T08:03:00.000Z  2026-08-10T08:13:00.000Z  Task 3",
      "session_03  task_02    claimed  2026-08-10T08:02:00.000Z  2026-08-10T08:12:00.000Z  Task 2",
      "more held by session_03: maia board tasks list --session session_03",
      "",
    ].join("\n"),
  );
  const none = await runHeld(["session", "show", "session_01"]);
  assert.match(none.output, /held-tasks:\s+0\n/u);
  assert.doesNotMatch(none.output, /HELD TASK|more held/u);
  const one = await runHeld(["session", "show", "session_02"]);
  assert.match(
    one.output,
    /held-tasks:\s+1\nSESSION {5}HELD TASK {2}STATE {4}CLAIMED {19}LEASE UNTIL {15}TITLE\nsession_02 {2}task_01 {4}claimed {2}2026-08-10T08:01:00\.000Z {2}2026-08-10T08:11:00\.000Z {2}Task 1\n/u,
  );
  const three = await runHeld(["session", "show", "session_03"]);
  assert.match(three.output, /held-tasks:\s+5\n/u);
  assert.deepEqual(three.output.match(/task_0\d/gu), [
    "task_04",
    "task_03",
    "task_02",
  ]);
  assert.match(
    three.output,
    /more held by session_03: maia board tasks list --session session_03\n/u,
  );
  const json = await Promise.all([
    runHeld(["--json", "session", "list", "--project", "project_01"]),
    runHeld(["--json", "session", "show", "session_03"]),
  ]);
  assert.deepEqual(
    json.map(({ code, output }) => [code, JSON.parse(output) as unknown]),
    [
      [
        0,
        {
          ok: true,
          result: {
            command: "session.list",
            result: { items: holders, method: "session.list" },
          },
        },
      ],
      [
        0,
        {
          ok: true,
          result: {
            command: "session.show",
            result: { method: "session.show", session: holders[2] },
          },
        },
      ],
    ],
  );
});

const startResult = {
  delivery: "new" as const,
  method: "session.start" as const,
  receipt: { ...receipt, aggregateRevision: "2", method: "session.start" },
  session: { ...session, revision: "2", state: "starting" as const },
};

const runStartWait = async (state: "failed" | "running" | "starting") => {
  const waited: unknown[] = [];
  const out: string[] = [];
  const dependencies = scriptedDependencies(absentNodeConnector, {
    ...NO_REMOTE_NODES,
    awaitSessionRunning: (input) =>
      Effect.sync(() => {
        waited.push(input);
        return {
          ok: true as const,
          value: { ...session, revision: "3", state },
        };
      }),
    startSession: () =>
      Effect.succeed({ ok: true as const, value: startResult }),
  });
  const io: CliIo = {
    stderr: (text) => out.push(text),
    stdout: (text) => out.push(text),
  };
  const code = await makeTestCli(dependencies)(
    ["session", "start", session.id, "--expected-revision", "1", "--wait"],
    "0.0.0",
    io,
  );
  return { code, output: out.join(""), waited };
};

void test("session start --wait reports the Session once it runs, stops or the deadline passes", async () => {
  const running = await runStartWait("running");
  assert.equal(running.code, 0);
  assert.deepEqual(running.waited, [
    { deadlineMilliseconds: 120_000, sessionId: session.id },
  ]);
  assert.equal(
    running.output,
    `session:  ${session.id}\nstate:    running\nrevision: 3\n`,
  );
  const [failed, starting] = await Promise.all([
    runStartWait("failed"),
    runStartWait("starting"),
  ]);
  assert.deepEqual([failed.code, starting.code], [70, 74]);
});

/** The Node's refusal of a start whose Session is past the revision it carries. */
const movedOn = {
  error: {
    code: "storage_conflict",
    message: "The session revision changed before the start.",
    retryable: true,
  },
  ok: false,
} as const;

/** The Node's refusal of a start of a Session that runs: the same code, no revision involved. */
const notIdle = {
  error: {
    code: "storage_conflict",
    message: "The session is not idle.",
    retryable: true,
  },
  ok: false,
} as const;

const startAccepted = { ok: true, value: startResult } as const;

/**
 * A start of a Session that reads at revision 1, then at `later` on every
 * read after the first; the Node answers the start with `started`.
 */
const runStart = async (
  extra: readonly string[],
  started: Effect.Success<
    ReturnType<CliDependencies["startSession"]>
  > = startAccepted,
  later: string = session.revision,
) => {
  const calls: unknown[] = [];
  const capture = createIo();
  const code = await makeTestCli(
    makeDependencies({
      showSession: (sessionId) => {
        const revision = calls.length === 0 ? session.revision : later;
        calls.push(["show", sessionId]);
        return Effect.succeed({
          ok: true,
          value: { method: "session.show", session: { ...session, revision } },
        });
      },
      startSession: (input) => {
        calls.push(["start", input]);
        return Effect.succeed(started);
      },
    }),
  )(["session", "start", session.id, ...extra], "0.0.0", capture.io);
  return {
    calls,
    code,
    stderr: capture.stderr.join(""),
    stdout: capture.stdout.join(""),
  };
};

const startAt = (expectedRevision: string) => [
  "start",
  { expectedRevision, sessionId: session.id },
];

void test("session start without --expected-revision reads the Session's revision, then starts at it", async () => {
  const run = await runStart([]);
  assert.equal(run.code, 0);
  assert.deepEqual(run.calls, [["show", session.id], startAt("1")]);
});

void test("session start --expected-revision sends that revision and reads nothing", async () => {
  const run = await runStart(["--expected-revision", "7"]);
  assert.equal(run.code, 0);
  assert.deepEqual(run.calls, [startAt("7")]);
});

void test("session start at a named stale revision is refused with the Node's conflict, exit 75", async () => {
  const run = await runStart(["--expected-revision", "0"], movedOn);
  assert.equal(run.code, 75);
  assert.equal(run.stdout, "");
  assert.equal(run.stderr, `maia: ${movedOn.error.message}\n`);
  assert.deepEqual(run.calls, [startAt("0")]);
});

void test("session start whose Session moves between the read and the start names the command to run again and starts once", async () => {
  const run = await runStart([], movedOn, "2");
  assert.equal(run.code, 75);
  assert.equal(run.stdout, "");
  assert.equal(
    run.stderr,
    `maia: The revision changed after this command read it (1, now 2). Run 'maia session start ${session.id}' again.\n`,
  );
  assert.deepEqual(run.calls, [
    ["show", session.id],
    startAt("1"),
    ["show", session.id],
  ]);
});

void test("session start of a Session that is not idle keeps the Node's message and starts once", async () => {
  const run = await runStart([], notIdle);
  assert.equal(run.code, 75);
  assert.equal(run.stdout, "");
  assert.equal(run.stderr, `maia: ${notIdle.error.message}\n`);
  assert.deepEqual(run.calls, [
    ["show", session.id],
    startAt("1"),
    ["show", session.id],
  ]);
});

void test("session start at a named revision of a Session that is not idle reads nothing", async () => {
  const run = await runStart(["--expected-revision", "1"], notIdle, "2");
  assert.equal(run.code, 75);
  assert.equal(run.stderr, `maia: ${notIdle.error.message}\n`);
  assert.deepEqual(run.calls, [startAt("1")]);
});

void test("session start refuses --command-id without --expected-revision before any request", async () => {
  const run = await runStart(["--command-id", "start-1"]);
  assert.equal(run.code, 64);
  assert.deepEqual(run.calls, []);
  assert.match(
    run.stderr,
    /'--command-id' needs '--expected-revision' with the revision of the first attempt/u,
  );
});

const runWaitCli = async (argv: readonly string[], value = reached) => {
  const calls: unknown[] = [];
  const output: string[] = [];
  const dependencies = scriptedDependencies(absentNodeConnector, {
    waitSession: (waitInput) =>
      Effect.sync(() => {
        calls.push(waitInput);
        return { ok: true as const, value };
      }),
  });
  const io: CliIo = {
    stderr: (text) => output.push(text),
    stdout: (text) => output.push(text),
  };
  const code = await makeTestCli(dependencies)(argv, "0.0.0", io);
  return { calls, code, output: output.join("") };
};

void test("session wait maps flags, prints the Session and exits 74 when the timeout ends first", async () => {
  const done = await runWaitCli([
    "session",
    "wait",
    "session_a",
    "--until",
    "idle",
  ]);
  assert.equal(done.code, 0);
  assert.deepEqual(done.calls, [
    {
      sessionId: "session_a",
      states: ["idle"],
      timeoutMilliseconds: 600_000,
    },
  ]);
  assert.match(done.output, /state:\s+idle/u);
  const timedOut = await runWaitCli(
    ["session", "wait", "session_a", "--until", "idle", "--timeout", "30s"],
    waiting,
  );
  assert.equal(timedOut.code, 74);
  assert.deepEqual(timedOut.calls, [
    {
      sessionId: "session_a",
      states: ["idle"],
      timeoutMilliseconds: 30_000,
    },
  ]);
  const json = await runWaitCli(
    ["--json", "session", "wait", "session_a", "--until", "idle"],
    waiting,
  );
  assert.equal(json.code, 74);
  assert.deepEqual(JSON.parse(json.output), {
    ok: true,
    result: { command: "session.wait", result: waiting },
  });
});

void test("session wait takes one or more states, repeated or comma-separated", async () => {
  const repeated = await runWaitCli([
    "session",
    "wait",
    "session_a",
    "--until",
    "idle",
    "--until",
    "failed",
  ]);
  const listed = await runWaitCli([
    "session",
    "wait",
    "session_a",
    "--until=idle,failed",
  ]);
  const expected = [
    {
      sessionId: "session_a",
      states: ["idle", "failed"],
      timeoutMilliseconds: 600_000,
    },
  ];
  assert.deepEqual(repeated.calls, expected);
  assert.deepEqual(listed.calls, expected);
});

void test("session wait rejects a missing state and a bad timeout before any request", async () => {
  const noState = await runWaitCli(["session", "wait", "session_a"]);
  const badTimeout = await runWaitCli([
    "session",
    "wait",
    "session_a",
    "--until",
    "idle",
    "--timeout",
    "0",
  ]);
  assert.equal(noState.code, 64);
  assert.equal(badTimeout.code, 64);
  assert.deepEqual([...noState.calls, ...badTimeout.calls], []);
});

void test("session wait --activity sends the activities, and a finished turn prints as done", async () => {
  const waited = await runWaitCli(
    ["session", "wait", "session_a", "--activity", "idle,waiting_approval"],
    finishedTurn,
  );
  assert.equal(waited.code, 0);
  assert.deepEqual(waited.calls, [
    {
      activities: ["idle", "waiting_approval"],
      sessionId: "session_a",
      timeoutMilliseconds: 600_000,
    },
  ]);
  assert.match(waited.output, /activity:\s+done/u);
  assert.match(waited.output, /latest-turn:\s+completed/u);
  const json = await runWaitCli(
    ["--json", "session", "wait", "session_a", "--activity", "idle"],
    finishedTurn,
  );
  assert.deepEqual(JSON.parse(json.output), {
    ok: true,
    result: { command: "session.wait", result: finishedTurn },
  });
});

const createInRepository = (
  argv: readonly string[],
  options?: Parameters<typeof runInRepository>[1],
) => runInRepository(["session", "create", ...argv], options);

void test("inside a registered Project, session create --text takes no other option and asks the Node for its default", async () => {
  const created = await createInRepository(["--text", "Fix the build"]);
  assert.deepEqual(created.inputs, [
    {
      defaults: true,
      session: {},
      split: "whole",
      text: "Fix the build",
      workspaceId: "workspace_app",
    },
  ]);
  assert.match(created.stderr, /Stop here/u);
});

void test("outside a registered Project, session create names 'maia project register .' as the next command", async () => {
  const outside = await createInRepository(["--text", "Fix the build"], {
    registered: false,
  });
  assert.equal(outside.code, 64);
  assert.match(outside.stderr, /maia project register \./u);
  assert.deepEqual(outside.inputs, []);
});

void test("an option the person names reaches the planner over the default", async () => {
  const named = await createInRepository([
    "--harness",
    "claude-code",
    "--effort",
    "low",
    "--text",
    "Fix the build",
  ]);
  const lone = await createInRepository([
    "--effort",
    "low",
    "--model",
    "gpt-5",
    "--text",
    "Fix the build",
  ]);
  assert.deepEqual(
    [...named.inputs, ...lone.inputs].map((input) => input.session),
    [
      { effort: "low", executor: "claude-code" },
      { effort: "low", model: "gpt-5" },
    ],
  );
});

void test("a stale default is refused with its typed code and the options that pick another account", async () => {
  const stale = await createInRepository(["--text", "Fix the build"], {
    refusal: {
      code: SESSION_DEFAULT_STALE_ERROR_CODE,
      message:
        "The last-used account connection_gone of this Project is not enabled: name a harness or an account.",
      retryable: false,
    },
  });
  assert.notEqual(stale.code, 0);
  assert.match(stale.stderr, /"code":"session_default_stale"/u);
  assert.match(
    stale.stderr,
    /"hint":"Name '--harness' or '--connection' to pick the account\."/u,
  );
  assert.match(stale.stderr, /connection_gone/u);
});
