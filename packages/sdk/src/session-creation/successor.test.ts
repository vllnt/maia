import assert from "node:assert/strict";
import test from "node:test";

import type { ReceiptGetResult, Session } from "@maiaos/protocol";
import { Effect } from "effect";

import { MaiaClientError } from "../request/index.js";

import {
  handOffToSuccessor,
  type SuccessorClient,
  successorClientOf,
  SuccessorNotRunning,
} from "./effect.js";

const at = "2026-12-04T12:00:00.000Z";
const HANDOFF = "Earlier turns of session_src.";

const session = (state: Session["state"], revision: string): Session => ({
  createdAt: at,
  id: "session_new",
  projectId: "project_1",
  revision,
  schemaVersion: 4,
  state,
  updatedAt: at,
  workspaceId: "workspace_1",
  workspaceRevision: "1",
});

const receipt = (
  method: string,
  commandId: string,
  id: string,
): ReceiptGetResult["receipt"] => ({
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId,
  createdAt: at,
  eventCursor: "9",
  method,
  receiptId: `receipt_${commandId}`,
  schemaVersion: 1,
  state: "succeeded",
  target: { id, type: method === "turn.send" ? "turn" : "session" },
  updatedAt: at,
});

/** A Node in memory: the Session reaches `state` once started, and the handoff's receipt exists when `sent`. */
const makeNode = (script: {
  readonly sent?: boolean;
  readonly state?: Session["state"];
}) => {
  const log: unknown[][] = [];
  const client: SuccessorClient<never> = {
    awaitRunning: (sessionId) =>
      Effect.sync(() => {
        log.push(["await", sessionId]);
        return session(script.state ?? "running", "3");
      }),
    findReceipt: (commandId) =>
      Effect.sync(() => {
        log.push(["receipt", commandId]);
        return script.sent === true
          ? receipt("turn.send", commandId, "turn_sent")
          : undefined;
      }),
    sendTurn: (parameters) =>
      Effect.sync(() => {
        log.push([
          "send",
          parameters.commandId,
          parameters.expectedRevision,
          parameters.input.text,
        ]);
        return {
          delivery: "new" as const,
          method: "turn.send" as const,
          receipt: receipt("turn.send", parameters.commandId, "turn_new"),
          turn: {
            createdAt: at,
            id: "turn_new",
            input: parameters.input,
            revision: "1",
            schemaVersion: 1,
            sessionId: parameters.sessionId,
            sessionRevision: "3",
            state: "queued" as const,
            updatedAt: at,
          },
        };
      }),
    startSession: (parameters) =>
      Effect.sync(() => {
        log.push(["start", parameters.commandId, parameters.expectedRevision]);
        return {
          delivery: "new" as const,
          method: "session.start" as const,
          receipt: receipt(
            "session.start",
            parameters.commandId,
            "session_new",
          ),
          session: session("starting", "2"),
        };
      }),
  };
  return { client, log };
};

const SUCCESSOR = {
  delivery: "new" as const,
  handoff: HANDOFF,
  session: session("idle", "1"),
};

void test("a successor starts, runs and takes the handoff as its first turn under IDs its confirmation derives", async () => {
  const { client, log } = makeNode({});
  const handed = await Effect.runPromise(
    handOffToSuccessor(client, "fork_1", SUCCESSOR),
  );
  assert.deepEqual(log, [
    ["start", "fork_1.start", "1"],
    ["await", "session_new"],
    ["send", "fork_1.send", "3", HANDOFF],
  ]);
  assert.equal(handed.turnId, "turn_new");
  assert.equal(handed.session.state, "running");
});

void test("a successor without a handoff starts and runs idle, and sends no turn", async () => {
  const { client, log } = makeNode({});
  const handed = await Effect.runPromise(
    handOffToSuccessor(client, "fork_1", {
      delivery: "new",
      session: session("idle", "1"),
    }),
  );
  assert.deepEqual(log, [
    ["start", "fork_1.start", "1"],
    ["await", "session_new"],
  ]);
  assert.equal(handed.turnId, undefined);
  assert.equal(handed.session.state, "running");
});

void test("a replayed confirmation finds the handoff's receipt and sends it no second time", async () => {
  const { client, log } = makeNode({ sent: true });
  const handed = await Effect.runPromise(
    handOffToSuccessor(client, "fork_1", {
      ...SUCCESSOR,
      delivery: "duplicate",
    }),
  );
  assert.equal(handed.turnId, "turn_sent");
  assert.equal(
    log.some(([step]) => step === "send"),
    false,
  );
});

void test("a successor that does not run keeps its handoff unsent and names the command ID to retry", async () => {
  const { client, log } = makeNode({ state: "failed" });
  const failure = await Effect.runPromise(
    Effect.flip(handOffToSuccessor(client, "fork_1", SUCCESSOR)),
  );
  assert.ok(failure instanceof SuccessorNotRunning);
  assert.match(failure.message, /session_new is failed, not running/u);
  assert.match(failure.message, /command ID fork_1/u);
  assert.deepEqual(
    log.map(([step]) => step),
    ["start", "await"],
  );
});

const remote = (code: string) =>
  new MaiaClientError("remote_error", code, {
    remoteError: { code, message: code, retryable: false },
  });

void test("on an SDK client a missing receipt reads as none and any other failure stops the handoff", async () => {
  const ids = (prefix: "command" | "request") => Effect.succeed(`${prefix}_1`);
  const clientFailing = (code: string) =>
    successorClientOf(
      {
        getReceipt: () => Effect.fail(remote(code)),
        sendTurn: () => Effect.die(new Error("Unused.")),
        showSession: () => Effect.die(new Error("Unused.")),
        startSession: () => Effect.die(new Error("Unused.")),
      },
      ids,
    );
  assert.equal(
    await Effect.runPromise(
      clientFailing("resource_not_found").findReceipt("fork_1.send"),
    ),
    undefined,
  );
  const other = await Effect.runPromise(
    Effect.flip(clientFailing("node_unavailable").findReceipt("fork_1.send")),
  );
  assert.equal(other.remoteError?.code, "node_unavailable");
});
