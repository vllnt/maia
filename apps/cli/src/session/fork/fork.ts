import {
  type LocalNodeCallParameters,
  type LocalNodeCallResult,
  type ReceiptGetResult,
  type Session,
  sessionForkConfirmParametersSchema,
  type SessionStartResult,
  type TurnSendResult,
} from "@maiaos/sdk";
import type * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";

import {
  fields,
  type NodeResultPresenter,
  type OutputContext,
  writeNodeResult,
} from "../../command-line/emit/index.js";
import {
  CliArgumentError,
  type OptionSpec,
  type ParsedOptions,
  parseOptionsWith,
  requirePositionals,
} from "../../command-line/input/index.js";
import {
  confirmParameters,
  readTwoPhaseMode,
  runTwoPhase,
  TWO_PHASE_FLAGS,
} from "../../command-line/two-phase/index.js";
import {
  type CliNodeCall,
  type CliNodeEffect,
  commandIdentifier,
} from "../../local-node/index.js";

type Step = {
  readonly commandId: string;
  readonly expectedRevision: string;
  readonly sessionId: string;
};

/** What `session fork` and `session switch` ask of the Node; naming it keeps the commands out of the command-tree cycle. */
export type ForkDependencies = {
  readonly awaitSessionRunning?: (input: {
    readonly deadlineMilliseconds: number;
    readonly sessionId: string;
  }) => CliNodeEffect<Session>;
  readonly call?: CliNodeCall;
  readonly getReceipt: (commandId: string) => CliNodeEffect<ReceiptGetResult>;
  readonly sendTurn: (
    input: Step & { readonly prompt: string },
  ) => CliNodeEffect<TurnSendResult>;
  readonly startSession: (input: Step) => CliNodeEffect<SessionStartResult>;
};

export type ForkContext = OutputContext & {
  readonly dependencies: ForkDependencies;
};
type Fork =
  | LocalNodeCallResult<"session.fork.confirm">
  | LocalNodeCallResult<"session.switch.confirm">;
type Preview = LocalNodeCallResult<"session.fork.preview">;
type Wired = Required<ForkDependencies>;

/** The dependencies a successor Session needs, or the usage error that names the unavailable command. */
export const wireSuccessor = (
  dependencies: ForkDependencies,
  command: string,
): Wired => {
  const { awaitSessionRunning, call } = dependencies;
  if (awaitSessionRunning === undefined || call === undefined)
    throw new CliArgumentError(`${command} is unavailable.`);
  return { ...dependencies, awaitSessionRunning, call };
};

/** What `session fork` and `session switch` report: the new Session, its path, the receipt of its creation, its branch when it has a worktree, and the turn that carries the handoff. */
const withTurn = (
  { delivery, path, receipt, session, sourceSessionId }: Fork,
  turnId: string,
) =>
  ({
    ok: true,
    value: {
      delivery,
      path,
      receiptId: receipt.receiptId,
      sessionId: session.id,
      sourceSessionId,
      turnId,
      ...(session.worktree === undefined
        ? {}
        : { branch: session.worktree.branch }),
    },
  }) as const;
export type Forked = ReturnType<typeof withTurn>["value"];

const notRunning = (session: Session, commandId: string) =>
  ({
    error: {
      code: "storage_conflict",
      message: `The new Session ${session.id} is ${session.state}, not running: retry with command ID ${commandId} once it runs.`,
      retryable: session.state === "starting",
    },
    ok: false,
  }) as const;

/** Starts the new Session and waits until it runs. */
const startForked = (
  dependencies: Wired,
  commandId: string,
  { session }: Fork,
): CliNodeEffect<Session> =>
  Effect.gen(function* () {
    const started = yield* dependencies.startSession({
      commandId: `${commandId}.start`,
      expectedRevision: session.revision,
      sessionId: session.id,
    });
    if (!started.ok) return started;
    const running = yield* dependencies.awaitSessionRunning({
      deadlineMilliseconds: 120_000,
      sessionId: session.id,
    });
    if (!running.ok || running.value.state === "running") return running;
    return notRunning(running.value, commandId);
  });

/** Sends the handoff as the first turn; a retry that finds the send recorded sends nothing. */
const handOff = (
  dependencies: Wired,
  forked: Fork,
  send: Omit<Step, "sessionId">,
): CliNodeEffect<Forked> =>
  Effect.gen(function* () {
    const sent = yield* dependencies.getReceipt(send.commandId);
    if (sent.ok) return withTurn(forked, sent.value.receipt.target.id);
    if (sent.error.code !== "resource_not_found") return sent;
    const turn = yield* dependencies.sendTurn({
      ...send,
      prompt: forked.handoff,
      sessionId: forked.session.id,
    });
    return turn.ok ? withTurn(forked, turn.value.turn.id) : turn;
  });

/** Starts the new Session and sends the handoff as its first turn; the command ID derives the IDs of both steps, so a retry repeats neither. */
export const startAndHandOff = (
  dependencies: Wired,
  commandId: string,
  forked: Fork,
): CliNodeEffect<Forked> =>
  Effect.gen(function* () {
    const running = yield* startForked(dependencies, commandId, forked);
    if (!running.ok) return running;
    return yield* handOff(dependencies, forked, {
      commandId: `${commandId}.send`,
      expectedRevision: running.value.revision,
    });
  });

/** A piped preview carries what it names, so its confirmation takes no other input. */
export const requirePipedAlone = (
  { options, positionals }: ParsedOptions,
  carries: string,
): void => {
  if (positionals.length > 0 || options.size > 0)
    throw new CliArgumentError(
      `A piped preview carries its ${carries}: give '--confirm-stdin' alone.`,
    );
};

const FORK_OPTIONS: OptionSpec = {
  allowed: new Set(["--command-id", "--turn"]),
  allowedFlags: new Set(TWO_PHASE_FLAGS),
  repeatable: new Set(),
};

const previewFork = (
  dependencies: Wired,
  { options, positionals }: ParsedOptions,
): CliNodeEffect<Preview> => {
  requirePositionals(positionals, 1);
  const turnId = options.get("--turn");
  return Effect.flatMap(
    commandIdentifier(options.get("--command-id")),
    (commandId) =>
      dependencies.call("session.fork.preview", {
        commandId,
        sessionId: positionals[0] ?? "",
        ...(turnId === undefined ? {} : { turnId }),
      }),
  );
};

/** Creates the new Session under its receipt, starts it and hands the source's turns over. */
const confirmFork = (
  dependencies: Wired,
  confirmation: LocalNodeCallParameters<"session.fork.confirm">,
): CliNodeEffect<Forked> =>
  Effect.gen(function* () {
    const forked = yield* dependencies.call(
      "session.fork.confirm",
      confirmation,
    );
    if (!forked.ok) return forked;
    return yield* startAndHandOff(
      dependencies,
      confirmation.commandId,
      forked.value,
    );
  });

/** What a person reads before confirming; the proof stays out of human text and in `--json`, for the confirmation. */
const previewText = (preview: Preview): string =>
  fields([
    ["Session", preview.sessionId],
    ["Turn", preview.turnId],
    ["Checkpoint", preview.checkpoint],
    ["Path", preview.path],
    ["Command", preview.commandId],
    ["Revision", preview.expectedRevision],
    ["Valid until", preview.validUntil],
  ]);

const previewed: NodeResultPresenter<
  Preview,
  { readonly command: "session.fork.preview"; readonly result: Preview }
> = {
  toResult: (value) => ({ command: "session.fork.preview", result: value }),
  toText: ({ result }) => previewText(result),
};

const confirmed: NodeResultPresenter<
  Forked,
  { readonly command: "session.fork.confirm"; readonly result: Forked }
> = {
  toResult: (value) => ({ command: "session.fork.confirm", result: value }),
  toText: ({ result }) => fields(Object.entries(result)),
};

/**
 * `maia session fork <session-id> [--turn <turn-id>] [--command-id <id>]`: a
 * preview, then a confirmation that creates a new Session whose first turn
 * carries the source's turns up to the turn, in its own worktree when the
 * source is a coding Session. The source Session keeps its tree and history.
 */
export const runSessionFork = (
  tokens: readonly string[],
  context: ForkContext,
): Effect.Effect<number, CliArgumentError, Crypto.Crypto> => {
  const parsed = parseOptionsWith(tokens, FORK_OPTIONS);
  const mode = readTwoPhaseMode(parsed.flags, context);
  if (mode === "confirm-stdin")
    requirePipedAlone(parsed, "Session, turn and command ID");
  const dependencies = wireSuccessor(context.dependencies, "Session fork");
  return runTwoPhase({
    confirm: (preview) =>
      Effect.flatMap(
        confirmParameters(sessionForkConfirmParametersSchema, preview, [
          "path",
        ]),
        (confirmation) => confirmFork(dependencies, confirmation),
      ),
    context,
    mode,
    preview: () => previewFork(dependencies, parsed),
    prompt: {
      describe: previewText,
      question:
        "Fork into a new Session at this turn? The source Session stays as it is.",
    },
    writeConfirm: (result) => writeNodeResult(result, context, confirmed),
    writePreview: (result) => writeNodeResult(result, context, previewed),
  });
};
