import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import {
  EXECUTOR_IDS,
  type LocalNodeRequestPayload,
  type LocalNodeSuccessResult,
  MAX_SESSION_COMMANDS,
  MAX_TURN_INPUT_BYTES,
  SESSION_COMMAND_REFUSED_ERROR_CODE,
  type SessionCommandConfirmResult,
  type SessionCommandListResult,
  type SessionCommandPreviewResult,
  type SessionCommandSendResult,
} from "@maiaos/protocol";
import { Clock, Effect, FileSystem, Option } from "effect";

import { canonicalJson, hash } from "../../canonical-json/index.js";
import {
  commandsAt,
  declaredCommands,
  refusedCommandMessage,
} from "../../harness/registry/index.js";
import {
  listRepositoryCommands,
  readRepositoryCommand,
  repositoryCommandText,
} from "../../repository-files/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { NodeDatabaseResource } from "../../storage/database/index.js";
import {
  findPersistedTurnSend,
  queueCommandTurn,
  queueGoalMirrorTurn,
  queueTurnRequest,
  type TurnRequestServices,
} from "../turn/application/index.js";
import { checkTurnText, confirmedCommandText } from "../turn/storage/index.js";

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

const nodeFiles = FileSystem.FileSystem.pipe(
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
const declaredFor = Effect.fn("SessionCommand.declared")(function* (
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

type Runnable = {
  readonly class: "mutating" | "read-only";
  readonly executor: string;
  /** A repository command, which sends its prompt rather than its command line. */
  readonly repository: boolean;
};

/** The runnable command a request names; one the executor does not declare, or refuses, fails naming it. */
const runnable = Effect.fn("SessionCommand.runnable")(function* (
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
      ...(resolved.repository ? { repository: true } : {}),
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
  const preview = {
    ...boundOf(bound),
    class: resolved.class,
    inputDigest,
    proof: services.database.previewProofs.seal(
      proofBinding(inputDigest, validUntil),
    ),
    validUntil,
  };
  return { preview, resolved };
});

const utf8 = new TextEncoder();

/**
 * A repository command's message: its prompt as the repository holds it
 * now, with the arguments in it. One the repository no longer holds, one
 * over a message's size, or one that is a native command line, fails.
 */
const repositoryText = Effect.fn("SessionCommand.repositoryText")(function* (
  services: SessionCommandServices,
  { arguments: arguments_, command, sessionId }: Bound,
  executor: string,
) {
  const root = yield* services.database.readSessionWorkingDirectory(sessionId);
  const prompt =
    root === undefined
      ? Option.none<string>()
      : yield* Effect.flatMap(nodeFiles, (files) =>
          readRepositoryCommand(files, root, command),
        );
  if (Option.isNone(prompt))
    return yield* refused(
      `The repository no longer holds the /${command} command.`,
    );
  const text = repositoryCommandText(prompt.value, arguments_);
  if (utf8.encode(text).byteLength > MAX_TURN_INPUT_BYTES)
    return yield* refused(
      `The /${command} command's prompt is over the ${String(MAX_TURN_INPUT_BYTES)} bytes a message holds.`,
    );
  const checked = checkTurnText(services.executors, executor, text);
  return typeof checked === "string" ? checked : yield* Effect.fail(checked);
});

/** The command line, or a repository command's prompt, as the Session's next turn, under the command's own command ID. */
const queueCommand = Effect.fn("SessionCommand.queue")(function* (
  services: SessionCommandServices,
  bound: Bound,
  resolved: Runnable,
) {
  const text = resolved.repository
    ? yield* repositoryText(services, bound, resolved.executor)
    : confirmedCommandText(bound.command, bound.arguments);
  const queue = resolved.repository ? queueTurnRequest : queueCommandTurn;
  return yield* queue(
    services,
    {
      method: "turn.send",
      parameters: {
        commandId: bound.commandId,
        expectedRevision: bound.expectedRevision,
        input: { text, type: "text" },
        sessionId: bound.sessionId,
      },
    },
    LOCAL_USER_ACTOR_ID,
  );
});

const listCommands = (
  services: SessionCommandServices,
  { sessionId }: CommandParameters<"session.command.list">,
): Effect.Effect<SessionCommandListResult, NodeRuntimeError> =>
  Effect.map(declaredFor(services, sessionId), ({ listed }) => ({
    ...listed,
    method: "session.command.list",
    sessionId,
  }));

const previewCommand = (
  services: SessionCommandServices,
  parameters: CommandParameters<"session.command.preview">,
): Effect.Effect<SessionCommandPreviewResult, NodeRuntimeError> =>
  Effect.map(sealPreview(services, parameters), ({ preview }) => ({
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
  const { preview, resolved } = yield* sealPreview(services, parameters);
  if (preview.class === "mutating")
    return {
      ...preview,
      class: "mutating",
      method: "session.command.send",
      outcome: "preview",
    };
  const { delivery, receipt, turn } = yield* queueCommand(
    services,
    parameters,
    resolved,
  );
  return {
    class: "read-only",
    delivery,
    method: "session.command.send",
    outcome: "sent",
    receipt,
    turn,
  };
});

/** Whether this Node sealed the confirmation's proof for its digest and end. */
const sealedHere = (
  services: SessionCommandServices,
  {
    inputDigest,
    proof,
    validUntil,
  }: CommandParameters<"session.command.confirm">,
): boolean =>
  services.database.previewProofs.matches(
    proofBinding(inputDigest, validUntil),
    proof,
  );

/** The confirmation matches the preview this Node sealed for `digest`, and has not expired. */
const checkConfirmation = Effect.fn("SessionCommand.checkConfirmation")(
  function* (
    services: SessionCommandServices,
    parameters: CommandParameters<"session.command.confirm">,
    digest: string,
  ) {
    const { inputDigest, validUntil } = parameters;
    if (inputDigest !== digest || !sealedHere(services, parameters))
      return yield* conflict(
        "The command confirmation no longer matches its preview.",
      );
    if ((yield* Clock.currentTimeMillis) >= Date.parse(validUntil))
      return yield* conflict(
        "The command confirmation has expired; preview the command again.",
      );
  },
);

const RUNNABLE_CLASSES = ["mutating", "read-only"] as const;

/** The turn queued under the confirmation's command ID for its command line; none before, or for other input. */
const recordedTurn = (services: SessionCommandServices, bound: Bound) =>
  findPersistedTurnSend(
    services.database,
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
  ).pipe(
    Effect.map(Option.fromNullishOr),
    Effect.catchIf(
      ({ code }) => code === "storage_conflict",
      () => Effect.succeedNone,
    ),
  );

/** The class whose digest the confirmation repeats at the Session's executor; none when it repeats no preview of this command line. */
const classConfirmed = Effect.fn("SessionCommand.classConfirmed")(function* (
  services: SessionCommandServices,
  parameters: CommandParameters<"session.command.confirm">,
) {
  const bound = boundOf(parameters);
  const { listed } = yield* declaredFor(services, bound.sessionId);
  return RUNNABLE_CLASSES.find(
    (kind) =>
      commandDigest(bound, {
        class: kind,
        executor: listed.executor,
        repository: false,
      }) === parameters.inputDigest,
  );
});

/**
 * The turn an earlier answer of this confirmation queued, for a retry whose
 * answer never came: under the same command ID, with the proof this Node
 * sealed and the digest of one class of the command, it comes back as a
 * duplicate, even past the offer's end or after the executor's list
 * changed, so the command never runs twice. A repository command's turn
 * holds its prompt, not its line, so it reconciles in `queueCommand` while
 * the offer holds.
 */
const confirmedEarlier = Effect.fn("SessionCommand.confirmedEarlier")(
  function* (
    services: SessionCommandServices,
    parameters: CommandParameters<"session.command.confirm">,
  ): Effect.fn.Return<
    SessionCommandConfirmResult | undefined,
    NodeRuntimeError
  > {
    const recorded = yield* recordedTurn(services, boundOf(parameters));
    if (Option.isNone(recorded) || !sealedHere(services, parameters)) return;
    const found = yield* classConfirmed(services, parameters);
    if (found === undefined) return;
    const { receipt, turn } = recorded.value;
    return {
      class: found,
      delivery: "duplicate",
      method: "session.command.confirm",
      receipt,
      turn,
    };
  },
);

/**
 * A person confirms the preview this Node sealed, unexpired, for a command
 * the executor still declares runnable. A retry of a confirmation whose
 * turn landed gets that turn's receipt first (`confirmedEarlier`).
 */
const confirmCommand = Effect.fn("SessionCommand.confirm")(function* (
  services: SessionCommandServices,
  parameters: CommandParameters<"session.command.confirm">,
): Effect.fn.Return<SessionCommandConfirmResult, NodeRuntimeError> {
  const earlier = yield* confirmedEarlier(services, parameters);
  if (earlier !== undefined) return earlier;
  const bound = boundOf(parameters);
  const resolved = yield* runnable(services, bound);
  yield* checkConfirmation(
    services,
    parameters,
    commandDigest(bound, resolved),
  );
  const { delivery, receipt, turn } = yield* queueCommand(
    services,
    bound,
    resolved,
  );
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

/** What the goal mirror reads besides a command: the Session's goal record. */
export type GoalMirrorServices = SessionCommandServices & {
  readonly database: Pick<NodeDatabaseResource, "readSessionGoal">;
};

/**
 * A person's change of a Session's goal: its command ID, the person, the
 * goal revision it made and the new text, or none for a clear.
 */
type GoalChange = {
  readonly actorId: string;
  readonly commandId: string;
  readonly revision: string;
  readonly sessionId: string;
  readonly text?: string;
};

/** The native command lines that replace the harness's goal: clear it, then set the text when there is one. */
const mirrorLines = (text?: string): readonly string[] =>
  text === undefined ? ["clear"] : ["clear", text];

/** A send between the revision read and the queue moves the Session on: read it again, up to this number of times. */
const MIRROR_ATTEMPTS = 3;

/** Stops a mirror whose goal a newer change moved on: that change mirrors itself. */
const STALE_CHANGE = makeNodeRuntimeError(
  "storage_conflict",
  "A newer change moved the goal on.",
);

/** Whether the goal still stands at the change's revision: a newer change mirrors itself, so this one stops. */
const stillCurrent = (services: GoalMirrorServices, change: GoalChange) =>
  services.database
    .readSessionGoal(change.sessionId)
    .pipe(Effect.map((record) => record?.revision === change.revision));

/** Queues `/goal <text>` as the `at`-th line of the mirror, at the Session's revision now. */
const queueGoalLine = (
  services: GoalMirrorServices,
  change: GoalChange,
  line: { readonly at: number; readonly text: string },
) =>
  services.database.showSession(change.sessionId).pipe(
    Effect.flatMap(({ session }) =>
      queueGoalMirrorTurn(
        services,
        {
          method: "turn.send",
          parameters: {
            commandId: `goal_mirror_${String(line.at)}_${hash(change.commandId)}`,
            expectedRevision: session.revision,
            input: {
              text: confirmedCommandText("goal", line.text),
              type: "text",
            },
            sessionId: change.sessionId,
          },
        },
        change.actorId,
      ),
    ),
    Effect.retry({
      times: MIRROR_ATTEMPTS - 1,
      while: ({ code }) => code === "storage_conflict",
    }),
  );

/** Queues each line in order, while the goal still stands at the change's revision. */
const queueLines = (
  services: GoalMirrorServices,
  change: GoalChange,
  lines: readonly string[],
): Effect.Effect<void, NodeRuntimeError> =>
  Effect.forEach(
    lines,
    (text, at) =>
      Effect.flatMap(stillCurrent(services, change), (current) =>
        current
          ? queueGoalLine(services, change, { at, text })
          : Effect.fail(STALE_CHANGE),
      ),
    { discard: true },
  ).pipe(
    Effect.catchIf(
      (error) => error === STALE_CHANGE,
      () => Effect.void,
    ),
  );

/** Whether the Session's executor declares a runnable `/goal` at its harness version; a repository command of that name is not it. */
const declaresGoal = Effect.fn("SessionCommand.declaresGoal")(function* (
  services: GoalMirrorServices,
  sessionId: string,
) {
  const { session } = yield* services.database.showSession(sessionId);
  if (session.executor === undefined) return false;
  const { listed, repository } = yield* declaredFor(services, sessionId);
  const goal = listed.commands.find(({ name }) => name === "goal");
  return (
    goal !== undefined && goal.class !== "refused" && !repository.has("goal")
  );
});

/**
 * Replaces the harness's own goal after a person changed Maia's: `/goal
 * clear`, then `/goal <text>`, as two command turns queued in that order
 * behind any running turn, as that person. The person's save is the
 * confirmation, and neither turn spends the goal's budget. Before each line
 * it checks the goal still stands at the change's revision, so a slower
 * mirror of an older change never lands after a newer one's. A Session
 * whose executor declares no runnable `/goal` at its harness version gets
 * nothing. Maia's stored goal stays the authority (D-235).
 */
export const mirrorGoalCommands = Effect.fn("SessionCommand.mirrorGoal")(
  function* (services: GoalMirrorServices, change: GoalChange) {
    if (!(yield* declaresGoal(services, change.sessionId))) return;
    yield* queueLines(services, change, mirrorLines(change.text));
  },
);

export const executeSessionCommandRequest = (
  services: SessionCommandServices,
  request: CommandRequest,
): Effect.Effect<
  | SessionCommandConfirmResult
  | SessionCommandListResult
  | SessionCommandPreviewResult
  | SessionCommandSendResult,
  NodeRuntimeError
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
