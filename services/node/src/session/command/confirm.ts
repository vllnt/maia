import {
  type LocalNodeSuccessResult,
  MAX_TURN_INPUT_BYTES,
  type SessionCommandConfirmResult,
  type SessionCommandListResult,
  type SessionCommandPreviewResult,
  type SessionCommandSendResult,
} from "@maiaos/protocol";
import { Clock, Effect, Option } from "effect";

import {
  readRepositoryCommand,
  repositoryCommandText,
} from "../../repository-files/index.js";
import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import {
  findPersistedTurnSend,
  queueCommandTurn,
  queueTurnRequest,
} from "../turn/application/index.js";
import { checkTurnText, confirmedCommandText } from "../turn/storage/index.js";

import {
  type Bound,
  boundOf,
  commandDigest,
  type CommandParameters,
  type CommandRequest,
  conflict,
  declaredFor,
  LOCAL_USER_ACTOR_ID,
  nodeFiles,
  PREVIEW_TTL_MS,
  proofBinding,
  refused,
  type Runnable,
  runnable,
  type SessionCommandServices,
} from "./declared/index.js";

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

export const listCommands = (
  services: SessionCommandServices,
  { sessionId }: CommandParameters<"session.command.list">,
): Effect.Effect<SessionCommandListResult, NodeRuntimeError> =>
  Effect.map(declaredFor(services, sessionId), ({ listed }) => ({
    ...listed,
    method: "session.command.list",
    sessionId,
  }));

export const previewCommand = (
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
export const sendCommand = Effect.fn("SessionCommand.send")(function* (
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
export const confirmCommand = Effect.fn("SessionCommand.confirm")(function* (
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
