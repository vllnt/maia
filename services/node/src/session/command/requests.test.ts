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
  executeSessionCommandRequest,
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

const bound = (command: string, arguments_?: string) => ({
  ...(arguments_ === undefined ? {} : { arguments: arguments_ }),
  command,
  commandId: `command_${command}`,
  expectedRevision: "4",
  sessionId: SESSION_ID,
});

const run = <TValue, TError>(effect: Effect.Effect<TValue, TError>) =>
  Effect.runPromise(effect);
const fail = <TValue, TError>(effect: Effect.Effect<TValue, TError>) =>
  Effect.runPromise(Effect.flip(effect));

describe("session commands", () => {
  it("refuses a command that changes what Maia owns, naming no operation", async () => {
    const node = makeNode();

    const failures = await Promise.all(
      ["login", "cd"].map((command) =>
        fail(
          executeSessionCommandRequest(node.services, {
            method: "session.command.send",
            parameters: bound(command),
          }),
        ),
      ),
    );

    expect(failures).toMatchObject([
      {
        code: "session_command_refused",
        message: "/login is refused: it changes login, which Maia owns.",
      },
      {
        code: "session_command_refused",
        message:
          "/cd is refused: it changes working directory, which Maia owns.",
      },
    ]);
    expect(node.sent).toEqual([]);
  });

  it("sends a read-only command as the next turn with that turn's receipt", async () => {
    const node = makeNode();

    const sent = await run(
      executeSessionCommandRequest(node.services, {
        method: "session.command.send",
        parameters: bound("status", "since noon"),
      }),
    );

    expect(sent).toMatchObject({
      class: "read-only",
      outcome: "sent",
      receipt: { commandId: "command_status", method: "turn.send" },
    });
    expect(node.sent).toEqual(["/status since noon"]);
  });

  it("returns a mutating command's preview, never a receipt, until a person confirms it", async () => {
    const node = makeNode();

    const previewed = await run(
      executeSessionCommandRequest(node.services, {
        method: "session.command.send",
        parameters: bound("compact"),
      }),
    );
    expect(previewed).toMatchObject({
      class: "mutating",
      method: "session.command.send",
      outcome: "preview",
    });
    expect(previewed).not.toHaveProperty("receipt");
    expect(node.sent).toEqual([]);

    const { inputDigest, proof, validUntil } = previewed as {
      readonly inputDigest: string;
      readonly proof: string;
      readonly validUntil: string;
    };
    const confirmed = await run(
      executeSessionCommandRequest(node.services, {
        method: "session.command.confirm",
        parameters: { ...bound("compact"), inputDigest, proof, validUntil },
      }),
    );

    expect(confirmed).toMatchObject({
      class: "mutating",
      method: "session.command.confirm",
      receipt: { commandId: "command_compact" },
    });
    expect(node.sent).toEqual(["/compact"]);
  });

  it("refuses a confirmation for a command whose class changed since its preview", async () => {
    const node = makeNode();
    const preview = await run(
      executeSessionCommandRequest(node.services, {
        method: "session.command.preview",
        parameters: bound("status"),
      }),
    );
    expect(preview).toMatchObject({ class: "read-only" });
    // The same Node, its preview seal and its Session, with `status` now declared mutating.
    const reclassed = Effect.runSync(
      makeExecutorRegistry([
        {
          ...testRegistration("test-commands", runtime),
          commands: {
            commands: [{ class: "mutating", name: "status" }],
            from: "1.2.0",
            transport: "test",
          },
        },
      ]),
    );

    const failure = await fail(
      executeSessionCommandRequest(
        { ...node.services, executors: reclassed },
        {
          method: "session.command.confirm",
          parameters: { ...bound("status"), ...pickSealed(preview) },
        },
      ),
    );

    expect([failure.code, failure.message]).toEqual([
      "storage_conflict",
      "The command confirmation no longer matches its preview.",
    ]);
    expect(node.sent).toEqual([]);
  });
});

const pickSealed = (preview: unknown) => {
  const { inputDigest, proof, validUntil } = preview as {
    readonly inputDigest: string;
    readonly proof: string;
    readonly validUntil: string;
  };
  return { inputDigest, proof, validUntil };
};
