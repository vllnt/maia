import {
  type LocalNodeRequestPayload,
  type LocalNodeSuccessResult,
  SESSION_COMMAND_REFUSED_ERROR_CODE,
  type SessionCommandConfirmResult,
  type SessionCommandListResult,
  type SessionCommandPreviewResult,
  type SessionCommandSendResult,
} from "@maiaos/protocol";
import { Clock, Effect, type FileSystem } from "effect";

import { canonicalJson, hash } from "../../canonical-json/index.js";
import {
  commandsAt,
  declaredCommands,
  refusedCommandMessage,
} from "../../harness/registry/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { NodeDatabaseResource } from "../../storage/database/index.js";
import {
  queueTurnRequest,
  type TurnRequestServices,
} from "../turn/application/index.js";
import { confirmedCommandText } from "../turn/storage/index.js";

import { readProjectCommands } from "./project-commands.js";

type CommandRequest = Extract<
  LocalNodeRequestPayload,
  {
    readonly method:
      | "session.command.confirm"
      | "session.command.list"
      | "session.command.preview"
      | "session.command.send";
  }
>;
type CommandParameters<TMethod extends CommandRequest["method"]> = Extract<
  CommandRequest,
  { readonly method: TMethod }
>["parameters"];
type Bound = CommandParameters<"session.command.send">;

export type SessionCommandServices = Omit<TurnRequestServices, "database"> & {
  readonly database: TurnRequestServices["database"] &
    Pick<
      NodeDatabaseResource,
      "readSessionHarnessVersion" | "readSessionWorkingDirectory"
    >;
};

/** The person at this Node: the CLI's and the confirmation's actor. */
const LOCAL_USER_ACTOR_ID = "actor_local_user";

/** A preview stays valid this long; a person confirms within it. */
const PREVIEW_TTL_MS = 30_000;

const refused = (message: string) =>
  Effect.fail(
    makeNodeRuntimeError(SESSION_COMMAND_REFUSED_ERROR_CODE, message),
  );

const conflict = (message: string) =>
  Effect.fail(makeNodeRuntimeError("storage_conflict", message));

/**
 * What the Session's executor declares now: its id, its transport, the
 * harness version the Session reported and the commands that version holds.
 */
const declaredFor = Effect.fn("SessionCommand.declared")(function* (
  services: SessionCommandServices,
  sessionId: string,
) {
  const { executor } = (yield* services.database.showSession(sessionId))
    .session;
  if (executor === undefined)
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "command_not_implemented",
        "This node runs commands on a Session that has an executor.",
      ),
    );
  const declared =
    services.executors === undefined
      ? undefined
      : declaredCommands(services.executors, executor.kind);
  const harnessVersion =
    yield* services.database.readSessionHarnessVersion(sessionId);
  return {
    commands: commandsAt(declared, harnessVersion),
    executor: executor.kind,
    ...(harnessVersion === undefined ? {} : { harnessVersion }),
    ...(declared === undefined ? {} : { transport: declared.transport }),
  };
});

/** The runnable command a request names; one the executor does not declare, or refuses, fails naming it. */
const runnable = Effect.fn("SessionCommand.runnable")(function* (
  services: SessionCommandServices,
  bound: Bound,
): Effect.fn.Return<
  {
    readonly class: "mutating" | "read-only";
    readonly executor: string;
  },
  NodeRuntimeError
> {
  const { command, sessionId } = bound;
  const declared = yield* declaredFor(services, sessionId);
  const found = declared.commands.find(({ name }) => name === command);
  if (found === undefined)
    return yield* refused(
      `The ${declared.executor} executor declares no /${command} command ${declared.harnessVersion === undefined ? "before its Session reports a harness version" : `at harness version ${declared.harnessVersion}`}.`,
    );
  if (found.class === "refused")
    return yield* refused(refusedCommandMessage(found));
  if (found.takesArguments === false && bound.arguments !== undefined)
    return yield* refused(
      `/${command} takes no instructions on the ${declared.executor} executor: send /${command} alone.`,
    );
  return { class: found.class, executor: declared.executor };
});

/** The request alone, without what a preview added to it. */
const boundOf = ({
  arguments: arguments_,
  command,
  commandId,
  expectedRevision,
  sessionId,
}: Bound): Bound => ({
  ...(arguments_ === undefined ? {} : { arguments: arguments_ }),
  command,
  commandId,
  expectedRevision,
  sessionId,
});

/**
 * What a preview binds: the operation, the actor, the request, the executor
 * and the class it declared, so a confirmation holds for the command the
 * person read and no other.
 */
const commandDigest = (
  bound: Bound,
  resolved: Effect.Success<ReturnType<typeof runnable>>,
): string =>
  hash(
    canonicalJson({
      actorId: LOCAL_USER_ACTOR_ID,
      ...boundOf(bound),
      class: resolved.class,
      executor: resolved.executor,
      method: "session.command.confirm",
    }),
  );

const proofBinding = (digest: string, validUntil: string): string =>
  `${digest}\n${validUntil}`;

/** The sealed preview of a runnable command; the Node stores and sends nothing. */
const sealPreview = Effect.fn("SessionCommand.seal")(function* (
  services: SessionCommandServices,
  bound: Bound,
) {
  const resolved = yield* runnable(services, bound);
  const validUntil = new Date(
    (yield* Clock.currentTimeMillis) + PREVIEW_TTL_MS,
  ).toISOString();
  const inputDigest = commandDigest(bound, resolved);
  return {
    ...boundOf(bound),
    class: resolved.class,
    inputDigest,
    proof: services.database.previewProofs.seal(
      proofBinding(inputDigest, validUntil),
    ),
    validUntil,
  };
});

/** The command line as the Session's next turn, under the command's own command ID. */
const queueCommand = (services: SessionCommandServices, bound: Bound) =>
  queueTurnRequest(
    services,
    {
      method: "turn.send",
      parameters: {
        commandId: bound.commandId,
        expectedRevision: bound.expectedRevision,
        input: {
          text: confirmedCommandText(bound.command, bound.arguments),
          type: "text",
        },
        sessionId: bound.sessionId,
      },
    },
    LOCAL_USER_ACTOR_ID,
  );

/**
 * The Project's own commands in the Session's working directory, when its
 * executor reads them from a folder; none while the executor's native
 * commands do not hold, before or below the harness version they need.
 */
const customCommandsOf = (
  services: SessionCommandServices,
  sessionId: string,
  { commands, executor }: Effect.Success<ReturnType<typeof declaredFor>>,
) => {
  const folder =
    services.executors === undefined || commands.length === 0
      ? undefined
      : declaredCommands(services.executors, executor)?.projectCommands;
  return folder === undefined
    ? Effect.succeed([])
    : Effect.flatMap(
        services.database.readSessionWorkingDirectory(sessionId),
        (workingDirectory) =>
          workingDirectory === undefined
            ? Effect.succeed([])
            : readProjectCommands(
                workingDirectory,
                folder,
                new Set(commands.map(({ name }) => name)),
              ),
      );
};

/**
 * The executor's native commands at the Session's harness version, then the
 * Project's own commands from its working directory, when the executor
 * reads them.
 */
const listCommands = Effect.fn("SessionCommand.list")(function* (
  services: SessionCommandServices,
  { sessionId }: CommandParameters<"session.command.list">,
): Effect.fn.Return<
  SessionCommandListResult,
  NodeRuntimeError,
  FileSystem.FileSystem
> {
  const declared = yield* declaredFor(services, sessionId);
  const custom = yield* customCommandsOf(services, sessionId, declared);
  return {
    ...declared,
    commands: [...declared.commands, ...custom],
    method: "session.command.list",
    sessionId,
  };
});

const previewCommand = (
  services: SessionCommandServices,
  parameters: CommandParameters<"session.command.preview">,
): Effect.Effect<SessionCommandPreviewResult, NodeRuntimeError> =>
  Effect.map(sealPreview(services, parameters), (preview) => ({
    ...preview,
    method: "session.command.preview",
  }));

/**
 * The pass-through: a command that reads goes to the executor as the next
 * turn; a mutating one returns its preview, never a receipt, whoever asks,
 * and waits for a person's confirmation.
 */
const sendCommand = Effect.fn("SessionCommand.send")(function* (
  services: SessionCommandServices,
  parameters: CommandParameters<"session.command.send">,
): Effect.fn.Return<SessionCommandSendResult, NodeRuntimeError> {
  const preview = yield* sealPreview(services, parameters);
  if (preview.class === "mutating")
    return {
      ...preview,
      class: "mutating",
      method: "session.command.send",
      outcome: "preview",
    };
  const { delivery, receipt, turn } = yield* queueCommand(services, parameters);
  return {
    class: "read-only",
    delivery,
    method: "session.command.send",
    outcome: "sent",
    receipt,
    turn,
  };
});

/** A person confirms the preview this Node sealed, unexpired, for a command the executor still declares runnable. */
const confirmCommand = Effect.fn("SessionCommand.confirm")(function* (
  services: SessionCommandServices,
  parameters: CommandParameters<"session.command.confirm">,
): Effect.fn.Return<SessionCommandConfirmResult, NodeRuntimeError> {
  const bound = boundOf(parameters);
  const resolved = yield* runnable(services, bound);
  const { inputDigest, proof, validUntil } = parameters;
  if (
    inputDigest !== commandDigest(bound, resolved) ||
    !services.database.previewProofs.matches(
      proofBinding(inputDigest, validUntil),
      proof,
    )
  )
    return yield* conflict(
      "The command confirmation no longer matches its preview.",
    );
  if ((yield* Clock.currentTimeMillis) >= Date.parse(validUntil))
    return yield* conflict(
      "The command confirmation has expired; preview the command again.",
    );
  const { delivery, receipt, turn } = yield* queueCommand(services, bound);
  return {
    class: resolved.class,
    delivery,
    method: "session.command.confirm",
    receipt,
    turn,
  };
});

/**
 * The confirmation of the preview `session.command.send` answered for a
 * mutating command: what a person who read the command sends to run it. Any
 * other result holds nothing to confirm.
 */
export const confirmationOfSentCommand = (
  sent: LocalNodeSuccessResult,
):
  Extract<CommandRequest, { method: "session.command.confirm" }> | undefined =>
  sent.method === "session.command.send" && sent.outcome === "preview"
    ? {
        method: "session.command.confirm",
        parameters: {
          ...boundOf(sent),
          inputDigest: sent.inputDigest,
          proof: sent.proof,
          validUntil: sent.validUntil,
        },
      }
    : undefined;

export const executeSessionCommandRequest = (
  services: SessionCommandServices,
  request: CommandRequest,
): Effect.Effect<
  | SessionCommandConfirmResult
  | SessionCommandListResult
  | SessionCommandPreviewResult
  | SessionCommandSendResult,
  NodeRuntimeError,
  FileSystem.FileSystem
> => {
  switch (request.method) {
    case "session.command.confirm":
      return confirmCommand(services, request.parameters);
    case "session.command.list":
      return listCommands(services, request.parameters);
    case "session.command.preview":
      return previewCommand(services, request.parameters);
    case "session.command.send":
      return sendCommand(services, request.parameters);
  }
};
