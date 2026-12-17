import {
  type ReceiptGetResult,
  type Session,
  type SessionForkConfirmParameters,
  sessionForkConfirmParametersSchema,
  type SessionForkConfirmResult,
  type SessionForkPreviewResult,
  type SessionStartResult,
  type SessionSwitchConfirmResult,
  type TurnSendResult,
} from "@maiaos/sdk";
import {
  handOffToSuccessor,
  SUCCESSOR_RUNNING_DEADLINE_MILLISECONDS,
  type SuccessorClient,
  SuccessorNotRunning,
} from "@maiaos/sdk/node/effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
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
  type CliNodeEffect,
  type CliNodeResult,
  commandIdentifier,
} from "../../local-node/index.js";

import type { SessionBranching } from "./client.js";

type Step = {
  readonly commandId: string;
  readonly expectedRevision: string;
  readonly sessionId: string;
};

/** What `session fork` and `session switch` ask of the Node; naming it keeps the commands out of the command-tree cycle. */
export type ForkDependencies = Partial<SessionBranching> & {
  readonly awaitSessionRunning?: (input: {
    readonly deadlineMilliseconds: number;
    readonly sessionId: string;
  }) => CliNodeEffect<Session>;
  readonly getReceipt: (commandId: string) => CliNodeEffect<ReceiptGetResult>;
  readonly sendTurn: (
    input: Step & { readonly prompt: string },
  ) => CliNodeEffect<TurnSendResult>;
  readonly startSession: (input: Step) => CliNodeEffect<SessionStartResult>;
};

export type ForkContext = OutputContext & {
  readonly dependencies: ForkDependencies;
};
type Fork = SessionForkConfirmResult | SessionSwitchConfirmResult;
type Preview = SessionForkPreviewResult;
type Receipt = ReceiptGetResult["receipt"];
/** What starting a successor and handing the source's turns over takes. */
type Successor = Required<Omit<ForkDependencies, keyof SessionBranching>>;
type Wired = Successor &
  Pick<SessionBranching, "confirmSessionFork" | "previewSessionFork">;

/** The dependencies a successor Session needs, or the usage error that names the unavailable command. */
export const wireSuccessor = (
  dependencies: ForkDependencies,
  command: string,
): Successor => {
  const { awaitSessionRunning, getReceipt, sendTurn, startSession } =
    dependencies;
  if (awaitSessionRunning === undefined)
    throw new CliArgumentError(`${command} is unavailable.`);
  return { awaitSessionRunning, getReceipt, sendTurn, startSession };
};

/** A fork's dependencies, or the usage error that names the unavailable command. */
const wireFork = (dependencies: ForkDependencies): Wired => {
  const successor = wireSuccessor(dependencies, "Session fork");
  const { confirmSessionFork, previewSessionFork } = dependencies;
  if (confirmSessionFork === undefined || previewSessionFork === undefined)
    throw new CliArgumentError("Session fork is unavailable.");
  return { ...successor, confirmSessionFork, previewSessionFork };
};

/** What `session fork` and `session switch` report: the new Session, its path, the receipt of its creation, its branch when it has a worktree, and, for a rerun, the turn that carries the handoff. */
const withTurn = (
  { delivery, path, receipt, session, sourceSessionId }: Fork,
  turnId: string | undefined,
) =>
  ({
    ok: true,
    value: {
      delivery,
      path,
      receiptId: receipt.receiptId,
      sessionId: session.id,
      sourceSessionId,
      ...(turnId === undefined ? {} : { turnId }),
      ...(session.worktree === undefined
        ? {}
        : { branch: session.worktree.branch }),
    },
  }) as const;
export type Forked = ReturnType<typeof withTurn>["value"];

type Refused = Extract<CliNodeResult<never>, { readonly ok: false }>;

/** A dependency as the SDK's handoff takes it: the Node's refusal fails it. */
const failing =
  (crypto: SecureRandom.SecureRandom["Service"]) =>
  <TValue>(effect: CliNodeEffect<TValue>): Effect.Effect<TValue, Refused> =>
    effect.pipe(
      Effect.provideService(SecureRandom.SecureRandom, crypto),
      Effect.flatMap((result) =>
        result.ok ? Effect.succeed(result.value) : Effect.fail(result),
      ),
    );

/** A receipt the Node does not hold reads as none; any other refusal stays. */
const receiptOrNone = (
  found: Effect.Effect<ReceiptGetResult, Refused>,
): Effect.Effect<Receipt | undefined, Refused> =>
  found.pipe(
    Effect.map(({ receipt }): Receipt | undefined => receipt),
    Effect.catchIf(
      (refused) => refused.error.code === "resource_not_found",
      () => Effect.undefined,
    ),
  );

type Run = ReturnType<typeof failing>;

/** The two writes of a handoff, the start and the send, on the CLI's dependencies. */
const writesOf = (
  dependencies: Successor,
  run: Run,
): Pick<SuccessorClient<Refused>, "sendTurn" | "startSession"> => ({
  sendTurn: ({ commandId, expectedRevision, input, sessionId }) =>
    run(
      dependencies.sendTurn({
        commandId: commandId ?? "",
        expectedRevision,
        prompt: input.text,
        sessionId,
      }),
    ),
  startSession: ({ commandId, expectedRevision, sessionId }) =>
    run(
      dependencies.startSession({
        commandId: commandId ?? "",
        expectedRevision,
        sessionId,
      }),
    ),
});

/** The CLI's dependencies as the SDK's handoff client. */
const successorClient = (
  dependencies: Successor,
  crypto: SecureRandom.SecureRandom["Service"],
): SuccessorClient<Refused> => {
  const run = failing(crypto);
  return {
    awaitRunning: (sessionId) =>
      run(
        dependencies.awaitSessionRunning({
          deadlineMilliseconds: SUCCESSOR_RUNNING_DEADLINE_MILLISECONDS,
          sessionId,
        }),
      ),
    findReceipt: (commandId) =>
      receiptOrNone(run(dependencies.getReceipt(commandId))),
    ...writesOf(dependencies, run),
  };
};

/** The SDK's word for a successor that does not run, as the CLI reports it. */
const notRunning = ({ message, session }: SuccessorNotRunning): Refused => ({
  error: {
    code: "storage_conflict",
    message,
    retryable: session.state === "starting",
  },
  ok: false,
});

/** Starts the new Session and, for a rerun, sends the handoff as its first turn: the SDK's `handOffToSuccessor`, the flow every app runs after a confirmation. */
export const startAndHandOff = (
  dependencies: Successor,
  commandId: string,
  forked: Fork,
): CliNodeEffect<Forked> =>
  Effect.flatMap(SecureRandom.SecureRandom, (crypto) =>
    handOffToSuccessor(
      successorClient(dependencies, crypto),
      commandId,
      forked,
    ).pipe(
      Effect.match({
        onFailure: (failure): CliNodeResult<Forked> =>
          failure instanceof SuccessorNotRunning
            ? notRunning(failure)
            : failure,
        onSuccess: ({ turnId }) => withTurn(forked, turnId),
      }),
    ),
  );

/** A piped preview carries what it names, so its confirmation takes no other input. */
export const requirePipedAlone = (
  { flags, options, positionals }: ParsedOptions,
  carries: string,
): void => {
  const other = [...flags].some((flag) => !TWO_PHASE_FLAGS.includes(flag));
  if (positionals.length > 0 || options.size > 0 || other)
    throw new CliArgumentError(
      `A piped preview carries its ${carries}: give '--confirm-stdin' alone.`,
    );
};

const FORK_OPTIONS: OptionSpec = {
  allowed: new Set(["--command-id", "--text", "--turn"]),
  allowedFlags: new Set([...TWO_PHASE_FLAGS, "--rerun"]),
  repeatable: new Set(),
};

/** What `--rerun` and `--text` ask: no rerun, a retry of the turn's prompt, or an edit with `--text`. */
const rerunOf = ({ flags, options }: ParsedOptions) => {
  const text = options.get("--text");
  if (!flags.has("--rerun")) {
    if (text !== undefined)
      throw new CliArgumentError(
        "--text edits the turn a fork reruns: give --rerun with it.",
      );
    return {};
  }
  if (!options.has("--turn"))
    throw new CliArgumentError("--rerun names its turn: give --turn with it.");
  return { rerun: text === undefined ? {} : { text } };
};

const previewFork = (
  dependencies: Wired,
  parsed: ParsedOptions,
): CliNodeEffect<Preview> => {
  const { options, positionals } = parsed;
  requirePositionals(positionals, 1);
  const turnId = options.get("--turn");
  const rerun = rerunOf(parsed);
  return Effect.flatMap(
    commandIdentifier(options.get("--command-id")),
    (commandId) =>
      dependencies.previewSessionFork({
        commandId,
        ...rerun,
        sessionId: positionals[0] ?? "",
        ...(turnId === undefined ? {} : { turnId }),
      }),
  );
};

/** How a preview reruns its turn, as a person reads it. */
const rerunText = ({ rerun }: Preview): string | undefined => {
  if (rerun === undefined) return undefined;
  return rerun.text === undefined ? "retry" : "edit";
};

/** Creates the new Session under its receipt, starts it and hands the source's turns over. */
const confirmFork = (
  dependencies: Wired,
  confirmation: SessionForkConfirmParameters,
): CliNodeEffect<Forked> =>
  Effect.gen(function* () {
    const forked = yield* dependencies.confirmSessionFork(confirmation);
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
    ["Rerun", rerunText(preview)],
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

/** A Node's inbox item ID: of a piped proposal, a refusal repeats this alone. */
const INBOX_ITEM_ID = /^inbox_[a-f0-9]{32}$/u;

/**
 * Refuses a preview a bot proposed: its person approves it from the inbox,
 * where the Node confirms it under the command ID it stored. The CLI never
 * confirms one, so a proposal's preview changes nothing here.
 */
export const refuseProposal = (
  preview: object,
): Effect.Effect<object, CliArgumentError> => {
  const proposal: unknown = Reflect.get(preview, "proposal");
  if (proposal === undefined) return Effect.succeed(preview);
  const itemId: unknown = Reflect.get(new Object(proposal), "itemId");
  const approve =
    typeof itemId === "string" && INBOX_ITEM_ID.test(itemId)
      ? `maia inbox approve ${itemId}`
      : "maia inbox approve <inbox-id>";
  return Effect.fail(
    new CliArgumentError(
      `This preview is a bot's proposal, which its person approves from the inbox: run '${approve}'. Nothing changed.`,
    ),
  );
};

/** Confirms a preview this run made, or one piped back, unless a bot proposed it. */
const confirmPreview = (
  dependencies: Wired,
  preview: object,
): Effect.Effect<
  CliNodeResult<Forked>,
  CliArgumentError,
  SecureRandom.SecureRandom
> =>
  refuseProposal(preview).pipe(
    Effect.flatMap((unproposed) =>
      confirmParameters(sessionForkConfirmParametersSchema, unproposed, [
        "path",
        "proposal",
      ]),
    ),
    Effect.flatMap((confirmation) => confirmFork(dependencies, confirmation)),
  );

/**
 * `maia session fork <session-id> [--turn <turn-id> [--rerun [--text <text>]]]
 * [--command-id <id>]`: a preview, then a confirmation that creates a new
 * Session that starts idle, in its own worktree when the source is a coding
 * Session; its first message carries the source's turns up to the turn.
 * With `--rerun` the fork stops before the turn and its first turn runs at
 * once, ending with the turn's prompt again, or with `--text` in its place. The source Session keeps its tree and history.
 */
export const runSessionFork = (
  tokens: readonly string[],
  context: ForkContext,
): Effect.Effect<number, CliArgumentError, SecureRandom.SecureRandom> => {
  const parsed = parseOptionsWith(tokens, FORK_OPTIONS);
  const mode = readTwoPhaseMode(parsed.flags, context);
  if (mode === "confirm-stdin")
    requirePipedAlone(parsed, "Session, turn and command ID");
  const dependencies = wireFork(context.dependencies);
  return runTwoPhase({
    confirm: (preview) => confirmPreview(dependencies, preview),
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
