import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import type { TurnAttachmentPolicyResult } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import type { CliDependencies, CliIo } from "../../index.js";
import { makeTestCli, unexpected } from "../../testing/cli.js";
import {
  exactReference,
  NO_REMOTE_NODES,
  type ScriptedAnswer,
  scriptedCall,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../../testing/scripted-node.js";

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

const createIo = (prompt = "Inspect the repository.") => {
  const stderr: string[] = [];
  const stdout: string[] = [];
  const io: CliIo = {
    stderr: (text) => stderr.push(text),
    stdin: () => Effect.succeed(prompt),
    stdout: (text) => stdout.push(text),
  };
  return { io, stderr, stdout };
};

const createdAt = "2026-08-10T08:00:00.000Z";
const turn = {
  createdAt,
  id: "turn_01",
  input: { text: "Inspect the repository.", type: "text" },
  revision: "1",
  schemaVersion: 1,
  sessionId: "session_01",
  sessionRevision: "4",
  state: "queued",
  updatedAt: createdAt,
} as const;

const TURN_INTERRUPT_COMPACT_BUDGET_BYTES = 768;
const TURN_INTERRUPT_AUDIT_TARGET_BYTES = 480;
const TURN_INTERRUPT_AUDIT_TOKEN_ESTIMATE = 120;

void test("parses compact turn send, show, and interrupt commands", async () => {
  let sendInput: unknown;
  let interruptInput: unknown;
  let shownTurnId = "";
  const receipt = {
    actorId: "actor_local_user",
    aggregateRevision: "1",
    commandId: "command_turn_01",
    createdAt,
    eventCursor: "8",
    method: "turn.send",
    receiptId: "receipt_turn_01",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: turn.id, type: "turn" },
    updatedAt: createdAt,
  } as const;
  const interruptedTurn = {
    ...turn,
    revision: "5",
    state: "interrupted",
  } as const;
  const interruptReceipt = {
    ...receipt,
    aggregateRevision: "5",
    commandId: "command_t01",
    method: "turn.interrupt",
  } as const;
  const cli = makeTestCli(
    makeDependencies({
      interruptTurn: (input) => {
        interruptInput = input;
        return Effect.succeed({
          ok: true,
          value: {
            delivery: "new",
            method: "turn.interrupt",
            receipt: interruptReceipt,
            turn: interruptedTurn,
          },
        });
      },
      sendTurn: (input) => {
        sendInput = input;
        return Effect.succeed({
          ok: true,
          value: { delivery: "new", method: "turn.send", receipt, turn },
        });
      },
      showTurn: (turnId) => {
        shownTurnId = turnId;
        return Effect.succeed({
          ok: true,
          value: { method: "turn.show", turn },
        });
      },
    }),
  );
  const sendCapture = createIo();
  const interruptCapture = createIo();
  const interruptJsonCapture = createIo();
  const interruptGeneratedCapture = createIo();
  const showCapture = createIo();
  const showJsonCapture = createIo();
  const showContentCapture = createIo();

  assert.equal(
    await cli(
      [
        "session",
        "turn",
        "send",
        "--session",
        turn.sessionId,
        "--prompt-stdin",
        "--expected-revision",
        "3",
        "--command-id",
        receipt.commandId,
        "--json",
      ],
      "0.0.0",
      sendCapture.io,
    ),
    0,
  );
  assert.deepEqual(sendInput, {
    commandId: receipt.commandId,
    expectedRevision: "3",
    prompt: turn.input.text,
    sessionId: turn.sessionId,
  });
  assert.deepEqual(JSON.parse(sendCapture.stdout.join("")).result.result, {
    delivery: "new",
    receipt,
    revision: "1",
    sessionId: turn.sessionId,
    state: "queued",
    turnId: turn.id,
  });

  assert.equal(
    await cli(
      [
        "session",
        "turn",
        "interrupt",
        turn.id,
        "--expected-session-revision",
        "4",
        "--command-id",
        interruptReceipt.commandId,
      ],
      "0.0.0",
      interruptCapture.io,
    ),
    0,
  );
  assert.deepEqual(interruptInput, {
    commandId: interruptReceipt.commandId,
    expectedRevision: "4",
    turnId: turn.id,
  });
  assert.equal(
    interruptCapture.stdout.join(""),
    "turn:     turn_01\nstate:    interrupted\nrevision: 5\n",
  );

  assert.equal(
    await cli(
      [
        "session",
        "turn",
        "interrupt",
        turn.id,
        "--expected-session-revision",
        "4",
        "--json",
      ],
      "0.0.0",
      interruptJsonCapture.io,
    ),
    0,
  );
  assert.deepEqual(interruptInput, {
    expectedRevision: "4",
    turnId: turn.id,
  });
  const interruptJson = interruptJsonCapture.stdout.join("");
  const interruptCompact = JSON.parse(interruptJson).result.result as {
    readonly delivery: string;
    readonly receipt: typeof interruptReceipt;
    readonly revision: string;
    readonly sessionId: string;
    readonly state: string;
    readonly turnId: string;
  };
  assert.deepEqual(interruptCompact, {
    delivery: "new",
    receipt: interruptReceipt,
    revision: "5",
    sessionId: turn.sessionId,
    state: "interrupted",
    turnId: turn.id,
  });
  assert.deepEqual(Object.keys(interruptCompact).toSorted(), [
    "delivery",
    "receipt",
    "revision",
    "sessionId",
    "state",
    "turnId",
  ]);
  assert.doesNotMatch(
    interruptJson,
    /nativeRequired|phase|runtimeTurnId|threadId|"input"|responseText|tokenUsage/u,
  );
  const interruptJsonBytes = Buffer.byteLength(interruptJson, "utf8");
  assert.ok(interruptJsonBytes < TURN_INTERRUPT_COMPACT_BUDGET_BYTES);
  assert.equal(interruptJsonBytes, TURN_INTERRUPT_AUDIT_TARGET_BYTES);
  assert.equal(
    Math.ceil(interruptJsonBytes / 4),
    TURN_INTERRUPT_AUDIT_TOKEN_ESTIMATE,
  );

  assert.equal(
    await cli(
      [
        "session",
        "turn",
        "interrupt",
        turn.id,
        "--expected-session-revision",
        "4",
      ],
      "0.0.0",
      interruptGeneratedCapture.io,
    ),
    0,
  );
  assert.deepEqual(interruptInput, {
    expectedRevision: "4",
    turnId: turn.id,
  });

  assert.equal(
    await cli(["session", "turn", "show", turn.id], "0.0.0", showCapture.io),
    0,
  );
  assert.equal(shownTurnId, turn.id);
  assert.equal(
    showCapture.stdout.join(""),
    "turn:     turn_01\nstate:    queued\nrevision: 1\nsession:  session_01\n",
  );

  assert.equal(
    await cli(
      ["session", "turn", "show", turn.id, "--json"],
      "0.0.0",
      showJsonCapture.io,
    ),
    0,
  );
  assert.deepEqual(JSON.parse(showJsonCapture.stdout.join("")).result.result, {
    contentIncluded: false,
    method: "turn.show",
    turn: {
      id: turn.id,
      inputBytes: 23,
      revision: "1",
      sessionId: turn.sessionId,
      sessionRevision: "4",
      state: "queued",
    },
  });
  assert.ok(Buffer.byteLength(showJsonCapture.stdout.join(""), "utf8") < 512);

  assert.equal(
    await cli(
      ["session", "turn", "show", turn.id, "--include-content", "--json"],
      "0.0.0",
      showContentCapture.io,
    ),
    0,
  );
  assert.deepEqual(
    JSON.parse(showContentCapture.stdout.join("")).result.result,
    {
      contentIncluded: true,
      method: "turn.show",
      turn,
    },
  );
});

void test("turn show tells a person why a turn failed", async () => {
  const failure = {
    code: "authentication_failed",
    message: "The model provider rejected the credentials (HTTP 401).",
  };
  const cli = makeTestCli(
    makeDependencies({
      showTurn: () =>
        Effect.succeed({
          ok: true,
          value: {
            method: "turn.show",
            turn: {
              ...turn,
              failure,
              failureReason: "runtime_failed",
              revision: "4",
              state: "failed",
            },
          },
        }),
    }),
  );
  const capture = createIo();
  assert.equal(
    await cli(["session", "turn", "show", turn.id], "0.0.0", capture.io),
    0,
  );
  assert.equal(
    capture.stdout.join(""),
    "turn:     turn_01\nstate:    failed\nrevision: 4\nsession:  session_01\nfailed: authentication_failed: The model provider rejected the credentials (HTTP 401).\n",
  );
});

void test("turn show reads the note an automatic resume left, only when asked for content", async () => {
  const note = [
    "Maia automatic resume 1 of 3 allowed in the last hour.",
    "",
    "Maia stopped without warning while your previous turn was running.",
    "",
    "Approved actions that may or may not have finished:",
    "- command: git push origin feature",
  ].join("\n");
  const cli = makeTestCli(
    makeDependencies({
      showTurn: () =>
        Effect.succeed({
          ok: true,
          value: {
            method: "turn.show",
            turn: {
              ...turn,
              id: "turn_02",
              input: { text: note, type: "text" },
            },
          },
        }),
    }),
  );
  const withContent = createIo();
  const withoutContent = createIo();

  assert.equal(
    await cli(
      ["session", "turn", "show", "turn_02", "--include-content"],
      "0.0.0",
      withContent.io,
    ),
    0,
  );
  assert.equal(
    await cli(
      ["session", "turn", "show", "turn_02"],
      "0.0.0",
      withoutContent.io,
    ),
    0,
  );

  assert.equal(
    withContent.stdout.join(""),
    `turn:     turn_02\nstate:    queued\nrevision: 1\nsession:  session_01\ninput:\n${note}\n`,
  );
  assert.equal(
    withoutContent.stdout.join("").includes("automatic resume"),
    false,
  );
});

void test("rejects invalid turn input before SDK I/O", async () => {
  let calls = 0;
  const cli = makeTestCli(
    makeDependencies({
      interruptTurn: () => {
        calls += 1;
        return unexpected();
      },
      sendTurn: () => {
        calls += 1;
        return unexpected();
      },
    }),
  );

  assert.equal(
    await cli(
      [
        "session",
        "turn",
        "send",
        "--session",
        "session_01",
        "--prompt-stdin",
        "--expected-revision",
        "9223372036854775808",
      ],
      "0.0.0",
      createIo().io,
    ),
    64,
  );
  assert.equal(
    await cli(
      [
        "session",
        "turn",
        "send",
        "--session",
        "session_01",
        "--expected-revision",
        "1",
      ],
      "0.0.0",
      createIo().io,
    ),
    64,
  );
  assert.equal(
    await cli(
      [
        "session",
        "turn",
        "interrupt",
        "turn_01",
        "--expected-session-revision",
        "9223372036854775808",
      ],
      "0.0.0",
      createIo().io,
    ),
    64,
  );
  assert.equal(
    await cli(
      [
        "session",
        "turn",
        "interrupt",
        "turn_01",
        "--prompt-stdin",
        "--expected-session-revision",
        "1",
      ],
      "0.0.0",
      createIo().io,
    ),
    64,
  );
  assert.equal(
    await cli(
      [
        "session",
        "turn",
        "interrupt",
        "turn_01",
        "--include-content",
        "--expected-session-revision",
        "1",
      ],
      "0.0.0",
      createIo().io,
    ),
    64,
  );
  assert.equal(
    await cli(
      [
        "session",
        "turn",
        "interrupt",
        "turn_01",
        "--runtime-turn-id",
        "codex_turn_01",
        "--expected-session-revision",
        "1",
      ],
      "0.0.0",
      createIo().io,
    ),
    64,
  );
  assert.equal(
    await cli(
      ["session", "turn", "interrupt", "turn_01"],
      "0.0.0",
      createIo().io,
    ),
    64,
  );
  assert.equal(calls, 0);
});

void test("routes ordinary turn commands to the node boundary", async () => {
  let stdinCalls = 0;
  let sdkCalls = 0;
  const dependencies = makeDependencies({
    interruptTurn: () => {
      sdkCalls += 1;
      return unexpected();
    },
    sendTurn: () => {
      sdkCalls += 1;
      return unexpected();
    },
    showTurn: () => {
      sdkCalls += 1;
      return unexpected();
    },
  });
  const cli = makeTestCli(dependencies);
  const capture = createIo();
  const io: CliIo = {
    ...capture.io,
    stdin: () =>
      Effect.sync(() => {
        stdinCalls += 1;
        return "This must not be read.";
      }),
  };

  assert.equal(
    await cli(
      [
        "session",
        "turn",
        "send",
        "--session",
        "session_01",
        "--prompt-stdin",
        "--expected-revision",
        "1",
        "--json",
      ],
      "0.0.0",
      io,
    ),
    70,
  );
  assert.equal(
    await cli(["session", "turn", "show", "turn_01", "--json"], "0.0.0", io),
    70,
  );
  assert.equal(
    await cli(
      [
        "session",
        "turn",
        "interrupt",
        "turn_01",
        "--expected-session-revision",
        "1",
        "--json",
      ],
      "0.0.0",
      io,
    ),
    70,
  );
  assert.equal(stdinCalls, 1);
  assert.equal(sdkCalls, 3);

  const helpCapture = createIo();
  assert.equal(await cli(["help", "--json"], "0.0.0", helpCapture.io), 0);
  const help = JSON.parse(helpCapture.stdout.join("")) as {
    readonly result: {
      readonly commands: readonly {
        readonly children?: readonly { readonly name: string }[];
        readonly name: string;
      }[];
    };
  };
  assert.equal(
    help.result.commands
      .find((command) => command.name === "session")
      ?.children?.some((child) => child.name === "turn"),
    true,
  );
});

const session = {
  createdAt,
  id: "session_01",
  latestTurnId: "turn_09",
  projectId: "project_01",
  revision: "6",
  schemaVersion: 4,
  state: "running",
  updatedAt: createdAt,
  workspaceId: "workspace_01",
  workspaceRevision: "1",
} as const;

const sentTurn = {
  delivery: "new",
  method: "turn.send",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "1",
    commandId: "command_turn_01",
    createdAt,
    eventCursor: "8",
    method: "turn.send",
    receiptId: "receipt_turn_01",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: turn.id, type: "turn" },
    updatedAt: createdAt,
  },
  turn,
} as const;

const waitResult = (
  state: "completed" | "failed" | "outcome-unknown" | "running",
) => ({
  method: "turn.wait" as const,
  satisfied: state !== "running",
  turns: [
    {
      id: turn.id,
      revision: "3",
      sessionId: turn.sessionId,
      state,
      updatedAt: createdAt,
    },
  ],
});

/** The Node's refusal of a send whose Session is past the revision it carries. */
const movedOn = {
  error: {
    code: "storage_conflict",
    message: "The session revision changed before the turn was sent.",
    retryable: true,
  },
  ok: false,
} as const;

/** The Node's refusal of a send to a Session that does not run: the same code, no revision involved. */
const notRunning = {
  error: {
    code: "storage_conflict",
    message: "The session is idle, not running: start it first.",
    retryable: true,
  },
  ok: false,
} as const;

const accepted = { ok: true, value: sentTurn } as const;

type SendAnswers = {
  readonly later?: string;
  readonly sent?: Effect.Success<ReturnType<CliDependencies["sendTurn"]>>;
};

/**
 * A send whose Session reads at revision 6, then at `later` on every read
 * after the first, whose turn settles as `state`; the Node answers the send
 * with `sent`.
 */
const runSend = async (
  extra: readonly string[],
  state: "completed" | "failed" | "outcome-unknown" | "running" = "completed",
  { later = session.revision, sent = accepted }: SendAnswers = {},
) => {
  const calls: unknown[] = [];
  const capture = createIo();
  const cli = makeTestCli(
    makeDependencies({
      sendTurn: (input) => {
        calls.push(["send", input]);
        return Effect.succeed(sent);
      },
      showSession: (sessionId) => {
        const revision = calls.length === 0 ? session.revision : later;
        calls.push(["show", sessionId]);
        return Effect.succeed({
          ok: true,
          value: { method: "session.show", session: { ...session, revision } },
        });
      },
      waitTurns: (input) => {
        calls.push(["wait", input]);
        return Effect.succeed({ ok: true, value: waitResult(state) });
      },
    }),
  );
  const code = await cli(
    [
      "session",
      "turn",
      "send",
      "--session",
      session.id,
      "--prompt-stdin",
      ...extra,
    ],
    "0.0.0",
    capture.io,
  );
  return {
    calls,
    code,
    stderr: capture.stderr.join(""),
    stdout: capture.stdout.join(""),
  };
};

const sendAt = (expectedRevision: string) => [
  "send",
  {
    expectedRevision,
    prompt: "Inspect the repository.",
    sessionId: session.id,
  },
];

void test("turn send without --expected-revision reads the Session's revision, then sends at it", async () => {
  const run = await runSend([]);
  assert.equal(run.code, 0);
  assert.deepEqual(run.calls, [["show", session.id], sendAt("6")]);
});

void test("turn send --expected-revision sends that revision and reads nothing", async () => {
  const run = await runSend(["--expected-revision", "4"]);
  assert.equal(run.code, 0);
  assert.deepEqual(run.calls, [sendAt("4")]);
});

void test("turn send at a named stale revision is refused with the Node's conflict, exit 75", async () => {
  const run = await runSend(["--expected-revision", "4"], "completed", {
    later: "7",
    sent: movedOn,
  });
  assert.equal(run.code, 75);
  assert.equal(run.stdout, "");
  assert.equal(run.stderr, `maia: ${movedOn.error.message}\n`);
  assert.deepEqual(run.calls, [sendAt("4")]);
});

void test("turn send whose Session moves between the read and the send names the command to run again and sends once", async () => {
  const run = await runSend([], "completed", { later: "7", sent: movedOn });
  assert.equal(run.code, 75);
  assert.equal(run.stdout, "");
  assert.equal(
    run.stderr,
    `maia: The revision changed after this command read it (6, now 7). Run 'maia session turn send --session ${session.id} --prompt-stdin' again.\n`,
  );
  assert.deepEqual(run.calls, [
    ["show", session.id],
    sendAt("6"),
    ["show", session.id],
  ]);
});

void test("turn send to a Session that does not run keeps the Node's message and sends once", async () => {
  const run = await runSend([], "completed", { sent: notRunning });
  assert.equal(run.code, 75);
  assert.equal(run.stdout, "");
  assert.equal(run.stderr, `maia: ${notRunning.error.message}\n`);
  assert.deepEqual(run.calls, [
    ["show", session.id],
    sendAt("6"),
    ["show", session.id],
  ]);
});

void test("turn send refuses --command-id without --expected-revision before any request", async () => {
  const run = await runSend(["--command-id", "send-1"]);
  assert.equal(run.code, 64);
  assert.deepEqual(run.calls, []);
  assert.match(
    run.stderr,
    /'--command-id' needs '--expected-revision' with the revision of the first attempt/u,
  );
});

void test("turn send passes the same command ID and revision on a retry", async () => {
  const retryArguments = ["--expected-revision", "6", "--command-id", "send-1"];
  const first = await runSend(retryArguments);
  const retry = await runSend(retryArguments);
  assert.equal(first.code, 0);
  assert.deepEqual(retry.calls, first.calls);
  assert.deepEqual(first.calls[0], [
    "send",
    {
      commandId: "send-1",
      expectedRevision: "6",
      prompt: "Inspect the repository.",
      sessionId: session.id,
    },
  ]);
});

void test("turn send queues by default and with --queue, and sends delivery now only with --now", async () => {
  const queued = await runSend(["--expected-revision", "6", "--queue"]);
  const omitted = await runSend(["--expected-revision", "6"]);
  assert.deepEqual(queued.calls, [sendAt("6")]);
  assert.deepEqual(queued.calls, omitted.calls);
  assert.equal(queued.stdout, omitted.stdout);
  const now = await runSend(
    ["--expected-revision", "6", "--now", "--json"],
    "completed",
    {
      sent: {
        ok: true,
        value: {
          ...sentTurn,
          path: "interrupt-restart",
          sourceTurnId: "turn_00",
        },
      },
    },
  );
  assert.equal(now.code, 0);
  assert.deepEqual(now.calls, [
    [
      "send",
      {
        delivery: "now",
        expectedRevision: "6",
        prompt: "Inspect the repository.",
        sessionId: session.id,
      },
    ],
  ]);
  const { result } = JSON.parse(now.stdout).result;
  assert.deepEqual(
    [result.path, result.sourceTurnId, result.turnId, result.state],
    ["interrupt-restart", "turn_00", turn.id, "queued"],
  );
});

void test("turn send --now prints the path and the turn it reached, and none on an idle Session", async () => {
  const steered = await runSend(
    ["--expected-revision", "6", "--now"],
    "completed",
    {
      sent: {
        ok: true,
        value: { ...sentTurn, path: "native", sourceTurnId: "turn_00" },
      },
    },
  );
  assert.equal(
    steered.stdout,
    "turn:     turn_01\nstate:    queued\nrevision: 1\npath:     native\nsource:   turn_00\n",
  );
  const idle = await runSend(["--expected-revision", "6", "--now"]);
  assert.equal(
    idle.stdout,
    "turn:     turn_01\nstate:    queued\nrevision: 1\n",
  );
});

void test("turn send refuses --now with --queue before any request", async () => {
  const run = await runSend(["--now", "--queue"]);
  assert.equal(run.code, 64);
  assert.deepEqual(run.calls, []);
  assert.match(run.stderr, /'--now' and '--queue' cannot be used together/u);
});

void test("turn send --wait waits for its turn and exits by the outcome", async () => {
  const done = await runSend(["--expected-revision", "6", "--wait", "--json"]);
  assert.equal(done.code, 0);
  assert.deepEqual(done.calls[1], [
    "wait",
    {
      mode: "all",
      timeoutMilliseconds: 24 * 60 * 60 * 1000,
      turnIds: [turn.id],
    },
  ]);
  assert.deepEqual(
    JSON.parse(done.stdout).result.result.wait,
    waitResult("completed"),
  );
  const failed = await runSend(
    ["--expected-revision", "6", "--wait"],
    "failed",
  );
  assert.equal(failed.code, 70);
  assert.match(failed.stdout, /^turn: {5}turn_01\nstate: {4}failed\n/u);
  const unsettled = await runSend(
    ["--expected-revision", "6", "--wait"],
    "running",
  );
  assert.equal(unsettled.code, 74);
});

void test("turn send --wait exits 76 when a stopped Session leaves the outcome unknown", async () => {
  const run = await runSend(
    ["--expected-revision", "6", "--wait"],
    "outcome-unknown",
  );
  assert.equal(run.code, 76);
});

void test("turn send --wait names the accepted turn when the wait itself fails", async () => {
  const capture = createIo();
  const cli = makeTestCli(
    makeDependencies({
      sendTurn: () => Effect.succeed({ ok: true, value: sentTurn }),
      waitTurns: () =>
        Effect.succeed({
          error: {
            code: "node_unavailable",
            message: "The Node stopped answering.",
            retryable: true,
          },
          ok: false,
        }),
    }),
  );
  const code = await cli(
    [
      "session",
      "turn",
      "send",
      "--session",
      session.id,
      "--prompt-stdin",
      "--expected-revision",
      "6",
      "--wait",
    ],
    "0.0.0",
    capture.io,
  );
  assert.equal(code, 69);
  assert.match(
    capture.stderr.join(""),
    /Turn turn_01 was accepted, but waiting for it failed: The Node stopped answering\. Follow it with 'maia session turn wait turn_01'\./u,
  );
});

const runShow = async (
  argv: readonly string[],
  latestTurnId: false | string = session.latestTurnId,
) => {
  const calls: unknown[] = [];
  const capture = createIo();
  const { latestTurnId: _omitted, ...withoutTurn } = session;
  const cli = makeTestCli(
    makeDependencies({
      showSession: (sessionId) => {
        calls.push(["session", sessionId]);
        return Effect.succeed({
          ok: true,
          value: {
            method: "session.show",
            session:
              latestTurnId === false
                ? withoutTurn
                : { ...withoutTurn, latestTurnId },
          },
        });
      },
      showTurn: (turnId) => {
        calls.push(["turn", turnId]);
        return Effect.succeed({
          ok: true,
          value: { method: "turn.show", turn },
        });
      },
    }),
  );
  const code = await cli(
    ["session", "turn", "show", ...argv],
    "0.0.0",
    capture.io,
  );
  return {
    calls,
    code,
    stderr: capture.stderr.join(""),
    stdout: capture.stdout.join(""),
  };
};

void test("turn show --session --latest shows the Session's newest turn", async () => {
  const run = await runShow(["--session", session.id, "--latest"]);
  assert.equal(run.code, 0);
  assert.deepEqual(run.calls, [
    ["session", session.id],
    ["turn", "turn_09"],
  ]);
});

void test("turn show --latest is empty for a Session without output and refuses a half-given selector", async () => {
  const empty = await runShow(
    ["--session", session.id, "--latest", "--json"],
    false,
  );
  assert.equal(empty.code, 0);
  assert.deepEqual(empty.calls, [["session", session.id]]);
  assert.deepEqual(JSON.parse(empty.stdout).result.result, {
    contentIncluded: false,
    method: "turn.show",
  });
  const halves = await Promise.all([
    runShow(["--latest"]),
    runShow(["--session", session.id]),
    runShow(["turn_01", "--latest", "--session", session.id]),
  ]);
  assert.deepEqual(
    halves.map((run) => [run.code, run.calls.length]),
    [
      [64, 0],
      [64, 0],
      [64, 0],
    ],
  );
});

const steeredAt = "2026-11-19T10:00:00.000Z";
const DIGEST = "d".repeat(64);
const PROOF = "p".repeat(43);
const VALID_UNTIL = "2026-11-19T10:00:30.000Z";
const PROMPT = "Use the other API.";

const turnOf = (id: string, state: string, sessionRevision: string) => ({
  createdAt: steeredAt,
  id,
  input: { text: PROMPT, type: "text" },
  revision: "2",
  schemaVersion: 1,
  sessionId: "session_1",
  sessionRevision,
  state,
  updatedAt: steeredAt,
});

const fieldOf = (value: unknown, name: string): unknown =>
  Reflect.get(new Object(value), name);

/** The preview a Node answers: the steer echoed with the path, the digest, the proof and the expiry. */
const previewOf = (parameters: unknown, path = "interrupt-restart") => ({
  commandId: fieldOf(parameters, "commandId"),
  expectedRevision: fieldOf(parameters, "expectedRevision"),
  input: fieldOf(parameters, "input"),
  inputDigest: DIGEST,
  method: "turn.steer.preview",
  path,
  proof: PROOF,
  turnId: fieldOf(parameters, "turnId"),
  validUntil: VALID_UNTIL,
});

const confirmedOf = (parameters: unknown) => ({
  delivery: "new",
  method: "turn.steer.confirm",
  path: "interrupt-restart",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "5",
    commandId: fieldOf(parameters, "commandId"),
    createdAt: steeredAt,
    eventCursor: "9",
    method: "turn.send",
    receiptId: "receipt_steer",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "turn_2", type: "turn" },
    updatedAt: steeredAt,
  },
  source: turnOf("turn_1", "interrupted", "5"),
  turn: turnOf("turn_2", "queued", "5"),
});

const REFUSAL = {
  error: {
    code: "command_not_implemented",
    message:
      "The test-quiet executor cannot steer: it declares no steer and no interrupt for the interrupt-restart fallback on this node.",
    retryable: false,
  },
  ok: false,
} as const;

type Script = {
  readonly input?: string;
  readonly path?: string;
  readonly refuse?: "confirm" | "preview";
};

const runSteer = async (argv: readonly string[], script: Script = {}) => {
  const log: (readonly [string, unknown])[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const answer = (payload: unknown): ScriptedAnswer => {
    const exact = exactReference(payload);
    if (exact !== undefined) return exact;
    const method = String(fieldOf(payload, "method"));
    const parameters = fieldOf(payload, "parameters");
    log.push([method, parameters]);
    if (script.refuse === "preview" && method.endsWith("preview"))
      return REFUSAL;
    if (script.refuse === "confirm" && method.endsWith("confirm"))
      return REFUSAL;
    return {
      ok: true,
      result: method.endsWith("preview")
        ? previewOf(parameters, script.path)
        : confirmedOf(parameters),
    };
  };
  const code = await makeTestCli(
    scriptedDependencies(
      scriptedConnector(scriptedConnection(scriptedTransport(answer))),
      { ...NO_REMOTE_NODES, call: scriptedCall(answer) },
    ),
  )(argv, "0.0.0", {
    stderr: (text) => stderr.push(text),
    stdin: () => Effect.succeed(script.input ?? PROMPT),
    stdout: (text) => stdout.push(text),
  });
  return { code, log, stderr: stderr.join(""), stdout: stdout.join("") };
};

const STEER = [
  "session",
  "turn",
  "steer",
  "turn_1",
  "--expected-session-revision",
  "4",
  "--command-id",
  "steer_1",
];
const PREVIEW_PARAMETERS = {
  commandId: "steer_1",
  expectedRevision: "4",
  input: { text: PROMPT, type: "text" },
  turnId: "turn_1",
};
const CONFIRM_PARAMETERS = {
  ...PREVIEW_PARAMETERS,
  inputDigest: DIGEST,
  proof: PROOF,
  validUntil: VALID_UNTIL,
};
const loggedMethods = (log: readonly (readonly [string, unknown])[]) =>
  log.map(([step]) => step);

/** The preview a person pipes to `--confirm-stdin`: the `--json --dry-run` output. */
const previewed = async () => {
  const { stdout } = await runSteer([
    "--json",
    ...STEER,
    "--prompt-stdin",
    "--dry-run",
  ]);
  return stdout;
};

void test("--dry-run previews the steer, names the path and its cost, confirms nothing and keeps the proof out of text", async () => {
  const json = await runSteer([
    "--json",
    ...STEER,
    "--prompt-stdin",
    "--dry-run",
  ]);
  assert.equal(json.code, 0);
  assert.deepEqual(json.log, [["turn.steer.preview", PREVIEW_PARAMETERS]]);
  assert.deepEqual(JSON.parse(json.stdout).result, {
    command: "turn.steer.preview",
    result: previewOf(PREVIEW_PARAMETERS),
  });
  const text = await runSteer([...STEER, "--prompt-stdin", "--dry-run"]);
  assert.equal(text.code, 0);
  assert.match(text.stdout, /^path: +interrupt-restart$/mu);
  assert.match(text.stdout, /^effect: .*discards its in-flight work/mu);
  assert.match(text.stdout, /^revision: +4$/mu);
  assert.equal(text.stdout.includes(PROOF), false);
  assert.deepEqual(loggedMethods(text.log), ["turn.steer.preview"]);
});

void test("--yes previews, then confirms with what the preview returned, and a person sees the path and what became of the source turn", async () => {
  const confirmed = await runSteer([...STEER, "--prompt-stdin", "--yes"]);
  assert.equal(confirmed.code, 0);
  assert.deepEqual(confirmed.log, [
    ["turn.steer.preview", PREVIEW_PARAMETERS],
    ["turn.steer.confirm", CONFIRM_PARAMETERS],
  ]);
  assert.match(confirmed.stdout, /^path: +interrupt-restart$/mu);
  assert.match(confirmed.stdout, /^source: +turn_1 interrupted$/mu);
  const json = await runSteer(["--json", ...STEER, "--prompt-stdin", "--yes"]);
  assert.deepEqual(JSON.parse(json.stdout).result, {
    command: "turn.steer.confirm",
    result: {
      delivery: "new",
      path: "interrupt-restart",
      receipt: confirmedOf(PREVIEW_PARAMETERS).receipt,
      revision: "2",
      sessionId: "session_1",
      sourceState: "interrupted",
      sourceTurnId: "turn_1",
      state: "queued",
      turnId: "turn_2",
    },
  });
});

void test("a piped preview confirms the steer it describes and sends no preview of its own", async () => {
  const confirmed = await runSteer(
    ["--json", "session", "turn", "steer", "--confirm-stdin"],
    {
      input: await previewed(),
    },
  );
  assert.equal(confirmed.code, 0);
  assert.deepEqual(confirmed.log, [["turn.steer.confirm", CONFIRM_PARAMETERS]]);
  assert.equal(
    JSON.parse(confirmed.stdout).result.command,
    "turn.steer.confirm",
  );
});

void test("a refused steer names the executor and the capability it lacks, and nothing follows", async () => {
  const atPreview = await runSteer([...STEER, "--prompt-stdin", "--yes"], {
    refuse: "preview",
  });
  const atConfirm = await runSteer(
    ["session", "turn", "steer", "--confirm-stdin"],
    {
      input: await previewed(),
      refuse: "confirm",
    },
  );
  [atPreview, atConfirm].forEach(({ code, log, stderr }) => {
    assert.equal(code, 64);
    assert.match(stderr, /The test-quiet executor cannot steer/u);
    assert.match(stderr, /no interrupt/u);
    assert.deepEqual(
      loggedMethods(log).filter(
        (step) =>
          step !== "turn.steer.preview" && step !== "turn.steer.confirm",
      ),
      [],
    );
  });
  assert.deepEqual(loggedMethods(atPreview.log), ["turn.steer.preview"]);
});

void test("turn steer never confirms without a confirmation flag, and never reaches the Node on bad input", async () => {
  const piped = await previewed();
  const runs = await Promise.all([
    runSteer([...STEER, "--prompt-stdin"]),
    runSteer([...STEER, "--dry-run"]),
    runSteer([...STEER, "--yes"]),
    runSteer([...STEER, "--prompt-stdin", "--dry-run", "--yes"]),
    runSteer([...STEER, "--prompt-stdin", "--confirm-stdin"], { input: piped }),
    runSteer(["session", "turn", "steer", "turn_1", "--prompt-stdin", "--yes"]),
    runSteer([
      "session",
      "turn",
      "steer",
      "--prompt-stdin",
      "--yes",
      "--expected-session-revision",
      "4",
    ]),
    runSteer(["session", "turn", "steer", "turn_1", "--confirm-stdin"], {
      input: piped,
    }),
    runSteer(
      [
        "session",
        "turn",
        "steer",
        "--expected-session-revision",
        "4",
        "--confirm-stdin",
      ],
      { input: piped },
    ),
    runSteer(["session", "turn", "steer", "--confirm-stdin"], { input: "{}" }),
  ]);
  assert.deepEqual(
    runs.map(({ code, log }) => [code, log]),
    runs.map(() => [64, []]),
  );
  assert.match(runs[0]?.stderr ?? "", /--prompt-stdin --dry-run/u);
  assert.match(runs[1]?.stderr ?? "", /--prompt-stdin/u);
  assert.match(
    runs[4]?.stderr ?? "",
    /Use one of '--prompt-stdin' or '--confirm-stdin'/u,
  );
  assert.match(runs[7]?.stderr ?? "", /give '--confirm-stdin' alone/u);
});

const attachmentPolicy = (
  overrides: Partial<TurnAttachmentPolicyResult> = {},
): TurnAttachmentPolicyResult => ({
  accepted: true,
  maxBytes: 64,
  mediaTypes: ["image/png"],
  method: "turn.attachment.policy",
  sessionId: turn.sessionId,
  ...overrides,
});

const sendResult = {
  delivery: "new",
  method: "turn.send",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "1",
    commandId: "command_turn_01",
    createdAt,
    eventCursor: "8",
    method: "turn.send",
    receiptId: "receipt_turn_01",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: turn.id, type: "turn" },
    updatedAt: createdAt,
  },
  turn,
} as const;

const sendArguments = (...attach: readonly string[]) => [
  "session",
  "turn",
  "send",
  "--session",
  turn.sessionId,
  "--prompt-stdin",
  "--expected-revision",
  "3",
  "--json",
  ...attach.flatMap((path) => ["--attach", path]),
];

const PNG_BYTES = Buffer.from("89504e470d0a1a0a07", "hex");

const withImages = async (
  body: (paths: {
    readonly gif: string;
    readonly png: string;
  }) => Promise<void>,
) => {
  const directory = await mkdtemp(join(tmpdir(), "maia-turn-attach-"));
  const png = join(directory, "shot.png");
  const gif = join(directory, "anim.gif");
  await writeFile(png, PNG_BYTES);
  await writeFile(gif, "GIF89a-bytes");
  try {
    await body({ gif, png });
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
};

void test("turn send reads the Session's attachment policy, then sends the checked files", async () => {
  await withImages(async ({ png }) => {
    const policyFor: string[] = [];
    let sendInput: unknown;
    const cli = makeTestCli(
      makeDependencies({
        sendTurn: (input) => {
          sendInput = input;
          return Effect.succeed({ ok: true, value: sendResult });
        },
        showTurnAttachmentPolicy: (sessionId) => {
          policyFor.push(sessionId);
          return Effect.succeed({ ok: true, value: attachmentPolicy() });
        },
      }),
    );
    const capture = createIo();
    assert.equal(await cli(sendArguments(png), "0.0.0", capture.io), 0);
    assert.deepEqual(policyFor, [turn.sessionId]);
    assert.deepEqual(sendInput, {
      attachments: [
        {
          data: PNG_BYTES.toString("base64"),
          mediaType: "image/png",
          name: "shot.png",
        },
      ],
      expectedRevision: "3",
      prompt: turn.input.text,
      sessionId: turn.sessionId,
    });
    assert.equal(capture.stdout.join("").includes(png), false);
  });
});

void test("turn send refuses a disallowed file before it sends a byte", async () => {
  await withImages(async ({ gif, png }) => {
    let sent = 0;
    const cli = makeTestCli(
      makeDependencies({
        sendTurn: () => {
          sent += 1;
          return Effect.succeed({ ok: true, value: sendResult });
        },
        showTurnAttachmentPolicy: () =>
          Effect.succeed({ ok: true, value: attachmentPolicy() }),
      }),
    );
    const capture = createIo();
    assert.equal(await cli(sendArguments(png, gif), "0.0.0", capture.io), 64);
    assert.equal(sent, 0);
    const failure = JSON.parse(capture.stderr.join("")) as {
      readonly error: { readonly code: string; readonly message: string };
    };
    assert.equal(failure.error.code, "turn_attachment_refused");
    assert.match(failure.error.message, /"anim\.gif" is image\/gif/u);
  });
});

void test("turn send refuses files for an executor that takes none, and for a missing file, sending nothing", async () => {
  await withImages(async ({ png }) => {
    let sent = 0;
    const send = (accepted: boolean) =>
      makeTestCli(
        makeDependencies({
          sendTurn: () => {
            sent += 1;
            return Effect.succeed({ ok: true, value: sendResult });
          },
          showTurnAttachmentPolicy: () =>
            Effect.succeed({ ok: true, value: attachmentPolicy({ accepted }) }),
        }),
      );
    const blind = createIo();
    assert.equal(await send(false)(sendArguments(png), "0.0.0", blind.io), 64);
    assert.match(blind.stderr.join(""), /takes no attachments/u);
    const missing = createIo();
    assert.equal(
      await send(true)(sendArguments(`${png}.missing`), "0.0.0", missing.io),
      64,
    );
    assert.equal(missing.stderr.join("").includes(png), false);
    assert.equal(sent, 0);
  });
});

void test("turn send passes the Node's own error when the policy cannot be read", async () => {
  await withImages(async ({ png }) => {
    const cli = makeTestCli(
      makeDependencies({
        sendTurn: unexpected,
        showTurnAttachmentPolicy: () =>
          Effect.succeed({
            error: {
              code: "resource_not_found",
              message: "No Session has this identifier.",
              retryable: false,
            },
            ok: false,
          }),
      }),
    );
    const capture = createIo();
    assert.notEqual(await cli(sendArguments(png), "0.0.0", capture.io), 0);
    assert.match(capture.stderr.join(""), /resource_not_found/u);
  });
});

void test("turn send without files reads no policy and sends no attachments field", async () => {
  let policyReads = 0;
  let sendInput: object = {};
  const cli = makeTestCli(
    makeDependencies({
      sendTurn: (input) => {
        sendInput = input;
        return Effect.succeed({ ok: true, value: sendResult });
      },
      showTurnAttachmentPolicy: () => {
        policyReads += 1;
        return Effect.succeed({ ok: true, value: attachmentPolicy() });
      },
    }),
  );
  assert.equal(await cli(sendArguments(), "0.0.0", createIo().io), 0);
  assert.equal(policyReads, 0);
  assert.equal("attachments" in sendInput, false);
});

void test("turn check shows what a send to the Session may attach", async () => {
  const cli = makeTestCli(
    makeDependencies({
      showTurnAttachmentPolicy: (sessionId) =>
        Effect.succeed({
          ok: true,
          value: attachmentPolicy({ sessionId }),
        }),
    }),
  );
  const text = createIo();
  assert.equal(
    await cli(["session", "turn", "check", turn.sessionId], "0.0.0", text.io),
    0,
  );
  assert.match(text.stdout.join(""), /^accepted: +true$/mu);
  assert.match(text.stdout.join(""), /^max-bytes: +64$/mu);
  assert.match(text.stdout.join(""), /^types: +image\/png$/mu);
  const json = createIo();
  assert.equal(
    await cli(
      ["session", "turn", "check", turn.sessionId, "--json"],
      "0.0.0",
      json.io,
    ),
    0,
  );
  assert.deepEqual(JSON.parse(json.stdout.join("")).result, {
    command: "turn.attachment.policy",
    result: attachmentPolicy(),
  });
});

void test("turn read --attachment reads one file of the Session by its digest", async () => {
  const sha256 = "e".repeat(64);
  const asked: string[] = [];
  const read = {
    attachment: {
      byteLength: 3,
      mediaType: "text/html",
      name: "chart.html",
      sha256,
    },
    data: "PHA+",
    method: "turn.attachment.read",
    sessionId: turn.sessionId,
  } as const;
  const cli = makeTestCli(
    makeDependencies({
      readTurnAttachment: (sessionId, digest) => {
        asked.push(sessionId, digest);
        return Effect.succeed({ ok: true, value: read });
      },
    }),
  );
  const text = createIo();
  assert.equal(
    await cli(
      ["session", "turn", "read", turn.sessionId, "--attachment", sha256],
      "0.0.0",
      text.io,
    ),
    0,
  );
  assert.match(text.stdout.join(""), /^name: +chart\.html$/mu);
  assert.match(text.stdout.join(""), /^type: +text\/html$/mu);
  assert.doesNotMatch(text.stdout.join(""), /PHA\+/u);
  const json = createIo();
  assert.equal(
    await cli(
      [
        "session",
        "turn",
        "read",
        turn.sessionId,
        "--attachment",
        sha256,
        "--json",
      ],
      "0.0.0",
      json.io,
    ),
    0,
  );
  assert.deepEqual(JSON.parse(json.stdout.join("")).result, {
    command: "turn.attachment.read",
    result: read,
  });
  assert.deepEqual(asked, [turn.sessionId, sha256, turn.sessionId, sha256]);
});
