import assert from "node:assert/strict";
import test from "node:test";

import * as Effect from "effect/Effect";

import type { CliDependencies } from "../../index.js";
import { makeTestCli } from "../../testing/cli.js";
import {
  absentNodeConnector,
  exactReference,
  NO_REMOTE_NODES,
  scriptedCall,
  scriptedDependencies,
} from "../../testing/scripted-node.js";

const at = "2026-10-03T12:00:00.000Z";
const HANDOFF = "Earlier turns of session_src.\n\nUser:\nask one\n";
const receiptOf = (method: string, commandId: string, target: string) =>
  ({
    actorId: "actor_local_user",
    aggregateRevision: "1",
    commandId,
    createdAt: at,
    eventCursor: "9",
    method,
    receiptId: `receipt_${commandId}`,
    schemaVersion: 1,
    state: "succeeded",
    target: { id: target, type: method === "turn.send" ? "turn" : "session" },
    updatedAt: at,
  }) as const;
const session = {
  createdAt: at,
  id: "session_fork",
  projectId: "project_1",
  revision: "1",
  schemaVersion: 4,
  state: "idle",
  updatedAt: at,
  workspaceId: "workspace_1",
  workspaceRevision: "1",
} as const;
const forked = (delivery: "duplicate" | "new") => ({
  delivery,
  handoff: HANDOFF,
  method: "session.fork",
  path: "context-handoff",
  receipt: receiptOf("session.create", "fork_1", session.id),
  session,
  sourceSessionId: "session_src",
});
const turn = {
  createdAt: at,
  id: "turn_1",
  input: { text: HANDOFF, type: "text" },
  revision: "1",
  schemaVersion: 1,
  sessionId: session.id,
  sessionRevision: "3",
  state: "queued",
  updatedAt: at,
} as const;
const NOT_FOUND = {
  code: "resource_not_found",
  message: "No receipt.",
  retryable: false,
} as const;

type Script = {
  readonly fork?: unknown;
  readonly receipt?: "none" | "sent" | "unavailable";
  readonly state?: "failed" | "running";
};

const run = async (argv: readonly string[], script: Script = {}) => {
  const log: (readonly [string, unknown])[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const overrides: Partial<CliDependencies> = {
    ...NO_REMOTE_NODES,
    awaitSessionRunning: (input) =>
      Effect.sync(() => {
        log.push(["await", input.sessionId]);
        return {
          ok: true as const,
          value: {
            ...session,
            revision: "3",
            state: script.state ?? "running",
          },
        };
      }),
    call: scriptedCall((payload) => {
      const exact = exactReference(payload);
      if (exact !== undefined) return exact;
      log.push(["fork", payload]);
      return { ok: true, result: script.fork ?? forked("new") };
    }),
    getReceipt: (commandId) =>
      Effect.sync(() => {
        log.push(["receipt", commandId]);
        if (script.receipt === "sent")
          return {
            ok: true as const,
            value: {
              method: "receipt.get" as const,
              receipt: receiptOf("turn.send", commandId, turn.id),
              result: {},
            },
          };
        return {
          error:
            script.receipt === "unavailable"
              ? { ...NOT_FOUND, code: "node_unavailable" }
              : NOT_FOUND,
          ok: false as const,
        };
      }),
    sendTurn: (input) =>
      Effect.sync(() => {
        log.push(["send", input]);
        return {
          ok: true as const,
          value: {
            delivery: "new" as const,
            method: "turn.send" as const,
            receipt: receiptOf("turn.send", input.commandId ?? "", turn.id),
            turn,
          },
        };
      }),
    startSession: (input) =>
      Effect.sync(() => {
        log.push(["start", input]);
        return {
          ok: true as const,
          value: {
            delivery: "new" as const,
            method: "session.start" as const,
            receipt: receiptOf(
              "session.start",
              input.commandId ?? "",
              session.id,
            ),
            session: { ...session, revision: "2", state: "starting" as const },
          },
        };
      }),
  };
  const code = await makeTestCli(
    scriptedDependencies(absentNodeConnector, overrides),
  )(argv, "0.0.0", {
    stderr: (text) => stderr.push(text),
    stdout: (text) => stdout.push(text),
  });
  return { code, log, stderr: stderr.join(""), stdout: stdout.join("") };
};

const FORK = ["session", "fork", "session_src", "--command-id", "fork_1"];

void test("session fork starts the new Session and sends the handoff as its first turn", async () => {
  const json = await run(["--json", ...FORK]);
  assert.equal(json.code, 0);
  assert.deepEqual(json.log, [
    [
      "fork",
      {
        method: "session.fork",
        parameters: { commandId: "fork_1", sessionId: "session_src" },
      },
    ],
    [
      "start",
      {
        commandId: "fork_1.start",
        expectedRevision: "1",
        sessionId: session.id,
      },
    ],
    ["await", session.id],
    ["receipt", "fork_1.send"],
    [
      "send",
      {
        commandId: "fork_1.send",
        expectedRevision: "3",
        prompt: HANDOFF,
        sessionId: session.id,
      },
    ],
  ]);
  assert.deepEqual(JSON.parse(json.stdout).result, {
    command: "session.fork",
    result: {
      delivery: "new",
      path: "context-handoff",
      sessionId: session.id,
      sourceSessionId: "session_src",
      turnId: turn.id,
    },
  });
  const human = await run(FORK);
  assert.equal(
    human.stdout,
    `delivery:        new\npath:            context-handoff\nsessionId:       ${session.id}\nsourceSessionId: session_src\nturnId:          ${turn.id}\n`,
  );
});

void test("a retry after the handoff was sent returns the same Session and turn without sending again", async () => {
  const retry = await run(["--json", ...FORK], {
    fork: forked("duplicate"),
    receipt: "sent",
  });
  assert.equal(retry.code, 0);
  assert.deepEqual(
    retry.log.map(([step]) => step),
    ["fork", "start", "await", "receipt"],
  );
  assert.deepEqual(JSON.parse(retry.stdout).result.result, {
    delivery: "duplicate",
    path: "context-handoff",
    sessionId: session.id,
    sourceSessionId: "session_src",
    turnId: turn.id,
  });
});

void test("a receipt lookup that fails for another reason stops before any send", async () => {
  const lookup = await run(FORK, { receipt: "unavailable" });
  assert.equal(lookup.code, 69);
  assert.equal(
    lookup.log.some(([step]) => step === "send"),
    false,
  );
});

void test("a forked Session that does not run keeps its handoff unsent and names the command ID to retry", async () => {
  const failed = await run(FORK, { state: "failed" });
  assert.equal(failed.code, 70);
  assert.match(failed.stderr, /session_fork is failed, not running/u);
  assert.match(failed.stderr, /command ID fork_1/u);
  assert.deepEqual(
    failed.log.map(([step]) => step),
    ["fork", "start", "await"],
  );
});

void test("session fork needs one Session and reports a refusal without starting anything", async () => {
  const missing = await run(["session", "fork"]);
  assert.deepEqual([missing.code, missing.log], [64, []]);
  const refused = await makeTestCli(
    scriptedDependencies(absentNodeConnector, {
      ...NO_REMOTE_NODES,
      call: scriptedCall((payload) => ({
        ...(exactReference(payload) ?? {
          error: {
            code: "command_not_implemented",
            message: "A coding Session cannot be forked yet.",
            retryable: false,
          },
          ok: false,
        }),
      })),
      startSession: () => Effect.die(new Error("unexpected start")),
    }),
  )(FORK, "0.0.0", { stderr: () => 0, stdout: () => 0 });
  assert.equal(refused, 64);
});
