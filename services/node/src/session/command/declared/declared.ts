import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import {
  EXECUTOR_IDS,
  type LocalNodeRequestPayload,
  MAX_SESSION_COMMANDS,
  SESSION_COMMAND_REFUSED_ERROR_CODE,
} from "@maiaos/protocol";
import { Effect, FileSystem } from "effect";

import { canonicalJson, hash } from "../../../canonical-json/index.js";
import {
  commandsAt,
  declaredCommands,
  refusedCommandMessage,
} from "../../../harness/registry/index.js";
import { listRepositoryCommands } from "../../../repository-files/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import type { NodeDatabaseResource } from "../../../storage/database/index.js";
import type { TurnRequestServices } from "../../turn/application/index.js";

export type CommandRequest = Extract<
  LocalNodeRequestPayload,
  {
    readonly method:
      | "session.command.confirm"
      | "session.command.list"
      | "session.command.preview"
      | "session.command.send";
  }
>;
export type CommandParameters<TMethod extends CommandRequest["method"]> =
  Extract<CommandRequest, { readonly method: TMethod }>["parameters"];
export type Bound = CommandParameters<"session.command.send">;

export type SessionCommandServices = Omit<TurnRequestServices, "database"> & {
  readonly database: TurnRequestServices["database"] &
    Pick<
      NodeDatabaseResource,
      "readSessionHarnessVersion" | "readSessionWorkingDirectory"
    >;
};

/** The person at this Node: the CLI's and the confirmation's actor. */
export const LOCAL_USER_ACTOR_ID = "actor_local_user";

/** A preview stays valid this long; a person confirms within it. */
export const PREVIEW_TTL_MS = 30_000;

export const refused = (message: string) =>
  Effect.fail(
    makeNodeRuntimeError(SESSION_COMMAND_REFUSED_ERROR_CODE, message),
  );

export const conflict = (message: string) =>
  Effect.fail(makeNodeRuntimeError("storage_conflict", message));

export const nodeFiles = FileSystem.FileSystem.pipe(
  Effect.provide(NodeFileSystem.layer),
);

/**
 * A Claude Code Session's repository commands: each `.claude/commands` file
 * of its working directory whose name no command of its executor takes.
 * Claude loads no project settings under Maia, so it never finds them
 * itself. Each is a prompt the Node sends as the Session's next message;
 * none changes the harness itself, so none waits for a person to confirm it.
 */
const repositoryCommandsOf = Effect.fn("SessionCommand.repositoryCommands")(
  function* (
    services: SessionCommandServices,
    sessionId: string,
    executor: string,
  ) {
    if (executor !== EXECUTOR_IDS.claudeCode) return [];
    const root =
      yield* services.database.readSessionWorkingDirectory(sessionId);
    if (root === undefined) return [];
    const native = new Set(
      (services.executors === undefined
        ? undefined
        : declaredCommands(services.executors, executor)
      )?.commands.map(({ name }) => name),
    );
    const names = yield* Effect.flatMap(nodeFiles, (files) =>
      listRepositoryCommands(files, root),
    );
    return names.filter((name) => !native.has(name));
  },
);

/** The Session's executor; a Session without one runs no command. */
const executorOf = Effect.fn("SessionCommand.executor")(function* (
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
  return executor;
});

/**
 * What the Session's executor declares now: its id, its transport, the
 * harness version the Session reported and the commands that version holds,
 * then a Claude Code Session's repository commands, named apart.
 */
export const declaredFor = Effect.fn("SessionCommand.declared")(function* (
  services: SessionCommandServices,
  sessionId: string,
) {
  const executor = yield* executorOf(services, sessionId);
  const declared =
    services.executors === undefined
      ? undefined
      : declaredCommands(services.executors, executor.kind);
  const harnessVersion =
    yield* services.database.readSessionHarnessVersion(sessionId);
  const repository = yield* repositoryCommandsOf(
    services,
    sessionId,
    executor.kind,
  );
  return {
    listed: {
      commands: [
        ...commandsAt(declared, harnessVersion),
        ...repository.map((name) => ({ class: "read-only" as const, name })),
      ].slice(0, MAX_SESSION_COMMANDS),
      executor: executor.kind,
      ...(harnessVersion === undefined ? {} : { harnessVersion }),
      ...(declared === undefined ? {} : { transport: declared.transport }),
    },
    repository: new Set(repository),
  };
});

export type Runnable = {
  readonly class: "mutating" | "read-only";
  readonly executor: string;
  /** A repository command, which sends its prompt rather than its command line. */
  readonly repository: boolean;
};

/** The runnable command a request names; one the executor does not declare, or refuses, fails naming it. */
export const runnable = Effect.fn("SessionCommand.runnable")(function* (
  services: SessionCommandServices,
  { arguments: arguments_, command, sessionId }: Bound,
): Effect.fn.Return<Runnable, NodeRuntimeError> {
  const { listed: declared, repository } = yield* declaredFor(
    services,
    sessionId,
  );
  const found = declared.commands.find(({ name }) => name === command);
  if (found === undefined)
    return yield* refused(
      `The ${declared.executor} executor declares no /${command} command ${declared.harnessVersion === undefined ? "before its Session reports a harness version" : `at harness version ${declared.harnessVersion}`}.`,
    );
  if (found.class === "refused")
    return yield* refused(refusedCommandMessage(found));
  if (
    "takesArguments" in found &&
    found.takesArguments === false &&
    arguments_ !== undefined
  )
    return yield* refused(
      `/${command} takes no instructions on the ${declared.executor} executor: send /${command} alone.`,
    );
  return {
    class: found.class,
    executor: declared.executor,
    repository: repository.has(command),
  };
});

/** The request alone, without what a preview added to it. */
export const boundOf = ({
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
export const commandDigest = (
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
      ...(resolved.repository ? { repository: true } : {}),
    }),
  );

export const proofBinding = (digest: string, validUntil: string): string =>
  `${digest}\n${validUntil}`;
