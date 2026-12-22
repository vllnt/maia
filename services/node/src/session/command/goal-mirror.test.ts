import type { TurnSendParameters, TurnSendResult } from "@maiaos/protocol";
import { Effect, Option } from "effect";
import { describe, expect, it } from "vitest";

import { CODEX_COMMANDS } from "../../harness/codex/index.js";
import type { ExecutorRuntimeService } from "../../harness/conversation/index.js";
import { makeExecutorRegistry } from "../../harness/registry/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  steerUnsupported,
  testRegistration,
} from "../../testing/executor-registry.js";
import { makePreviewProofs } from "../preview-proof/index.js";

import {
  type GoalMirrorServices,
  mirrorGoalCommands,
  type SessionCommandServices,
} from "./requests.js";

const AT = "2026-11-25T10:00:00.000Z";
const SESSION_ID = "session_command";

const unexpected = () =>
  Effect.fail(
    makeNodeRuntimeError("internal_error", "An unexpected path was taken."),
  );

const runtime: ExecutorRuntimeService = {
  activateSession: () => Effect.void,
  interruptRunningTurn: unexpected,
  observeSessions: Effect.succeed([]),
  steerRunningTurn: steerUnsupported,
  stopSession: () => Effect.succeed(true),
  wakeSession: () => Effect.void,
};

const executors = Effect.runSync(
  makeExecutorRegistry([
    {
      ...testRegistration("test-commands", runtime),
      commands: {
        commands: [
          { class: "read-only", name: "status" },
          { class: "mutating", name: "compact" },
          {
            class: "refused",
            name: "login",
            operation: "connection.login.start",
            reason: "login",
          },
          { class: "refused", name: "cd", reason: "working-directory" },
        ],
        from: "1.2.0",
        transport: "test",
      },
    },
    testRegistration("test-plain", runtime),
    { ...testRegistration("codex-cli", runtime), commands: CODEX_COMMANDS },
    {
      ...testRegistration("claude-code", runtime),
      commands: {
        commands: [{ class: "mutating", name: "compact" }],
        from: "2.0.0",
        transport: "test",
      },
    },
  ]),
);

const turnResult = (parameters: TurnSendParameters): TurnSendResult => ({
  delivery: "new",
  method: "turn.send",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "5",
    commandId: parameters.commandId,
    createdAt: AT,
    eventCursor: "9",
    method: "turn.send",
    receiptId: "receipt_command",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "turn_command", type: "turn" },
    updatedAt: AT,
  },
  turn: {
    createdAt: AT,
    id: "turn_command",
    input: parameters.input,
    revision: "1",
    schemaVersion: 1,
    sessionId: parameters.sessionId,
    sessionRevision: "5",
    state: "queued",
    updatedAt: AT,
  },
});

/** A Node whose one Session runs `kind` at `version`, recording each turn it queues. */
const makeNode = (
  options: {
    readonly kind?: string;
    /** The Session's working directory, as its activation records it. */
    readonly root?: string;
    readonly version?: string;
  } = {},
) => {
  const sent: string[] = [];
  /** The turns this Node queued, by command ID, with the digest of their input, as the journal keeps them. */
  const recorded = new Map<
    string,
    { readonly requestDigest: string; readonly result: TurnSendResult }
  >();
  const kind = options.kind ?? "test-commands";
  const version = "version" in options ? options.version : "1.2.0";
  const services: SessionCommandServices = {
    database: {
      acknowledgeTurnInterrupt: unexpected,
      cancelTurn: unexpected,
      claimPreparedTurnInterrupt: unexpected,
      commit: unexpected,
      editTurn: unexpected,
      fenceTurnInterruptUnknown: unexpected,
      findCommand: ({ commandId, requestDigest }) => {
        const found = recorded.get(commandId);
        if (found === undefined)
          return Effect.succeed(Option.getOrUndefined(Option.none()));
        if (found.requestDigest !== requestDigest)
          return Effect.fail(
            makeNodeRuntimeError(
              "storage_conflict",
              "The command identifier was already used for different input.",
            ),
          );
        const { receipt, turn } = found.result;
        return Effect.succeed({
          actorId: receipt.actorId,
          aggregateRevision: receipt.aggregateRevision,
          createdAt: receipt.createdAt,
          duplicate: true,
          eventCursor: receipt.eventCursor,
          method: receipt.method,
          receiptId: receipt.receiptId,
          resultJson: JSON.stringify(turn),
          targetId: turn.id,
          targetType: "turn",
        });
      },
      prepareTurnInterrupt: unexpected,
      previewProofs: makePreviewProofs(),
      promoteTurn: unexpected,
      readSessionHarnessVersion: () => Effect.succeed(version),
      // An executor Session reads as the non-Pi identity; its executor decides.
      readSessionIdentity: () =>
        Effect.succeed({ profile: "codex", runtime: "codex" }),
      readSessionWorkingDirectory: () => Effect.succeed(options.root),
      readTurnInterrupt: unexpected,
      readTurnQueue: unexpected,
      sendTurn: ({ parameters, requestDigest }) =>
        Effect.sync(() => {
          sent.push(parameters.input.text);
          const result = turnResult(parameters);
          recorded.set(parameters.commandId, { requestDigest, result });
          return result;
        }),
      settleTurnInterrupt: unexpected,
      showSession: () =>
        Effect.succeed({
          method: "session.show",
          session: {
            createdAt: AT,
            executor: { connectionId: "connection_1", kind },
            id: SESSION_ID,
            projectId: "project_1",
            revision: "4",
            schemaVersion: 4,
            state: "idle",
            updatedAt: AT,
            workspaceId: "workspace_1",
            workspaceRevision: "1",
          },
        }),
      showTurn: unexpected,
    },
    executors,
  };
  return { sent, services };
};

const run = <TValue, TError>(effect: Effect.Effect<TValue, TError>) =>
  Effect.runPromise(effect);

/** The goal revision the mirrored change made. */
const CHANGED_AT = "2";

/**
 * A Node for the goal mirror: `node`'s Session on Codex, whose goal stands
 * at `goalRevision`, whose first `conflicts` sends lose their compare-and-set
 * to another send, and whose goal budget records each spend.
 */
const mirrorNode = (
  options: {
    readonly conflicts?: number;
    readonly goalRevision?: string;
    readonly kind?: string;
    readonly version?: string;
  } = {},
) => {
  const node = makeNode({
    kind: options.kind ?? "codex-cli",
    version: "version" in options ? options.version : CODEX_COMMANDS.from,
  });
  const spent: string[] = [];
  const conflicts = { left: options.conflicts ?? 0 };
  const { database } = node.services;
  const services: GoalMirrorServices = {
    ...node.services,
    database: {
      ...database,
      readSessionGoal: (sessionId) =>
        Effect.succeed({
          revision: options.goalRevision ?? CHANGED_AT,
          sessionId,
        }),
      sendTurn: (input) => {
        if (conflicts.left === 0) return database.sendTurn(input);
        conflicts.left -= 1;
        return Effect.fail(
          makeNodeRuntimeError("storage_conflict", "The Session moved on."),
        );
      },
      spendGoalBudget: (sessionId) =>
        Effect.sync(() => {
          spent.push(sessionId);
          return "spent" as const;
        }),
    },
  };
  return { sent: node.sent, services, spent };
};

/** Mirrors a person's goal change, which made goal revision 2, into the Session of `node`. */
const mirror = (node: ReturnType<typeof mirrorNode>, text?: string) =>
  run(
    mirrorGoalCommands(node.services, {
      actorId: "actor_local_user",
      commandId: "command_goal_update",
      revision: CHANGED_AT,
      sessionId: SESSION_ID,
      ...(text === undefined ? {} : { text }),
    }),
  );

describe("the harness's own goal after a person's goal change", () => {
  it("queues /goal clear, then /goal with the new text, without spending the goal's budget", async () => {
    const node = mirrorNode();
    await mirror(node, "Ship the chip row.");
    expect(node.sent).toEqual(["/goal clear", "/goal Ship the chip row."]);
    expect(node.spent).toEqual([]);
  });

  it("queues /goal clear alone for a cleared goal", async () => {
    const node = mirrorNode();
    await mirror(node);
    expect(node.sent).toEqual(["/goal clear"]);
  });

  it("reads the Session's revision again when another send moved it on", async () => {
    const node = mirrorNode({ conflicts: 2 });
    await mirror(node, "Ship it.");
    expect(node.sent).toEqual(["/goal clear", "/goal Ship it."]);
  });

  it("sends nothing once a newer change moved the goal on, since that change mirrors itself", async () => {
    const node = mirrorNode({ goalRevision: "3" });
    await mirror(node, "Ship it.");
    expect(node.sent).toEqual([]);
  });

  it("sends nothing to a harness that declares no /goal, or not at its version", async () => {
    const plain = mirrorNode({ kind: "test-commands", version: "1.2.0" });
    const older = mirrorNode({ version: "0.1.0" });
    const unreported = mirrorNode({ version: undefined });
    await Promise.all(
      [plain, older, unreported].map((node) => mirror(node, "Ship it.")),
    );
    expect([plain.sent, older.sent, unreported.sent]).toEqual([[], [], []]);
  });
});
