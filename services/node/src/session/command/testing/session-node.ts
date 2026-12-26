import type { TurnSendParameters, TurnSendResult } from "@maiaos/protocol";
import { Effect, Option } from "effect";

import { CODEX_COMMANDS } from "../../../harness/codex/index.js";
import type { ExecutorRuntimeService } from "../../../harness/conversation/index.js";
import { makeExecutorRegistry } from "../../../harness/registry/index.js";
import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import {
  steerUnsupported,
  testRegistration,
} from "../../../testing/fake-runtimes/index.js";
import { makePreviewProofs } from "../../preview-proof/index.js";
import type { SessionCommandServices } from "../requests.js";

export const AT = "2026-11-25T10:00:00.000Z";
export const SESSION_ID = "session_command";

const unexpected = () =>
  Effect.fail(
    makeNodeRuntimeError("internal_error", "An unexpected path was taken."),
  );

export const runtime: ExecutorRuntimeService = {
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

type Database = SessionCommandServices["database"];

/** The turns a Node queued, by command ID, with the digest of their input, as the journal keeps them. */
type Recorded = Map<
  string,
  { readonly requestDigest: string; readonly result: TurnSendResult }
>;

/** The database calls a command never makes: each one fails the test that reaches it. */
const UNUSED_CALLS = {
  acknowledgeTurnInterrupt: unexpected,
  cancelTurn: unexpected,
  claimPreparedTurnInterrupt: unexpected,
  commit: unexpected,
  editTurn: unexpected,
  fenceTurnInterruptUnknown: unexpected,
  prepareTurnInterrupt: unexpected,
  promoteTurn: unexpected,
  readTurnInterrupt: unexpected,
  readTurnQueue: unexpected,
  settleTurnInterrupt: unexpected,
  showTurn: unexpected,
};

const findCommand =
  (recorded: Recorded): Database["findCommand"] =>
  ({ commandId, requestDigest }) => {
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
  };

const sendTurn =
  (sent: string[], recorded: Recorded): Database["sendTurn"] =>
  ({ parameters, requestDigest }) =>
    Effect.sync(() => {
      sent.push(parameters.input.text);
      const result = turnResult(parameters);
      recorded.set(parameters.commandId, { requestDigest, result });
      return result;
    });

const showSession =
  (kind: string): Database["showSession"] =>
  () =>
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
    });

type NodeOptions = {
  readonly kind?: string;
  /** The Session's working directory, as its activation records it. */
  readonly root?: string;
  readonly version?: string;
};

/** A Node whose one Session runs `kind` at `version`, recording each turn it queues. */
export const makeNode = (options: NodeOptions = {}) => {
  const sent: string[] = [];
  const recorded: Recorded = new Map();
  const version = "version" in options ? options.version : "1.2.0";
  const services: SessionCommandServices = {
    database: {
      ...UNUSED_CALLS,
      findCommand: findCommand(recorded),
      previewProofs: makePreviewProofs(),
      readSessionHarnessVersion: () => Effect.succeed(version),
      // An executor Session reads as the non-Pi identity; its executor decides.
      readSessionIdentity: () =>
        Effect.succeed({ profile: "codex", runtime: "codex" }),
      readSessionWorkingDirectory: () => Effect.succeed(options.root),
      sendTurn: sendTurn(sent, recorded),
      showSession: showSession(options.kind ?? "test-commands"),
    },
    executors,
  };
  return { sent, services };
};

export const bound = (command: string, arguments_?: string) => ({
  ...(arguments_ === undefined ? {} : { arguments: arguments_ }),
  command,
  commandId: `command_${command}`,
  expectedRevision: "4",
  sessionId: SESSION_ID,
});

export const run = <TValue, TError>(effect: Effect.Effect<TValue, TError>) =>
  Effect.runPromise(effect);
export const fail = <TValue, TError>(effect: Effect.Effect<TValue, TError>) =>
  Effect.runPromise(Effect.flip(effect));
