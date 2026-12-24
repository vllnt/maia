import {
  type FailureDetail,
  MAX_TURN_INPUT_BYTES,
  MAX_TURN_WAIT_IDS,
  type TurnAttachmentUpload,
  type TurnSendResult,
  type TurnShowResult,
  turnSteerConfirmParametersSchema,
  type TurnSteerConfirmResult,
  type TurnSteerPreviewResult,
  type TurnTokenUsage,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  confirmParameters,
  type ParsedOptions,
  parseOptions,
  parseOptionsWith,
  readOptionalRevision,
  readRevisionOption,
  readWaitTimeoutSeconds,
  reportError,
  requestedTwoPhaseMode,
  requirePositionals,
  runTwoPhase,
  TWO_PHASE_FLAGS,
  type TwoPhaseMode,
  writeNodeResult,
  writeSuccess,
} from "../../command-line/index.js";
import {
  changeAtRevision,
  type CliNodeEffect,
  type CliNodeResult,
  commandIdentifier,
} from "../../local-node/index.js";

import { readTurnAttachments } from "./attachments.js";
import type { TurnSteer, WaitTurnsInput } from "./client/index.js";
import type {
  CliTurnAttachmentRead,
  CliTurnAttachments,
  CliTurnMutation,
  CliTurnQueue,
  CliTurnShow,
  CliTurnSteer,
  CliTurnSteerPreview,
  CliTurnWait,
} from "./output.js";
import {
  formatTurnAttachmentRead,
  formatTurnAttachments,
  formatTurnMutation,
  formatTurnQueue,
  formatTurnSend,
  formatTurnShow,
  formatTurnSteer,
  formatTurnSteerPreview,
  formatTurnWait,
  summarizeTurnMutation,
  turnWaitExitCode,
} from "./output.js";

const utf8 = new TextEncoder();

/** `--wait` has no default deadline of its own: it waits up to the longest `turn wait` allows. */
const SEND_WAIT_MILLISECONDS = 24 * 60 * 60 * 1000;

type TurnSendArguments = {
  /** The files `--attach` names, in the order given. */
  readonly attach: readonly string[];
  readonly commandId?: string;
  /** The revision the person named; without one the command reads the Session's. */
  readonly expectedRevision?: string;
  /** `--now`: the message reaches the running turn. Without it, or with `--queue`, it queues. */
  readonly now: boolean;
  readonly sessionId: string;
  readonly wait: boolean;
};

/** `--attach` repeats; its values join with a comma, so a path holds none. */
const TURN_SEND_OPTIONS = {
  allowed: new Set([
    "--attach",
    "--command-id",
    "--expected-revision",
    "--session",
  ]),
  allowedFlags: new Set(["--now", "--prompt-stdin", "--queue", "--wait"]),
  repeatable: new Set(["--attach"]),
};

const parseTurnSendArguments = (
  tokens: readonly string[],
): TurnSendArguments => {
  const parsed = parseOptionsWith(tokens, TURN_SEND_OPTIONS);
  requirePositionals(parsed.positionals, 0);
  const sessionId = parsed.options.get("--session");
  if (sessionId === undefined) {
    throw new CliArgumentError("Option '--session' is required.");
  }
  if (!parsed.flags.has("--prompt-stdin")) {
    throw new CliArgumentError("Option '--prompt-stdin' is required.");
  }
  const now = parsed.flags.has("--now");
  if (now && parsed.flags.has("--queue")) {
    throw new CliArgumentError(
      "Options '--now' and '--queue' cannot be used together.",
    );
  }
  const commandId = parsed.options.get("--command-id");
  const expectedRevision = readOptionalRevision(parsed.options);
  return {
    attach: parsed.options.get("--attach")?.split(",") ?? [],
    now,
    sessionId,
    wait: parsed.flags.has("--wait"),
    ...(commandId === undefined ? {} : { commandId }),
    ...(expectedRevision === undefined ? {} : { expectedRevision }),
  };
};

/** A failed wait for an accepted turn: say the turn exists and how to follow it. */
const waitFailure = <TError extends { readonly message: string }>(
  turnId: string,
  error: TError,
): TError => ({
  ...error,
  message: `Turn ${turnId} was accepted, but waiting for it failed: ${error.message} Follow it with 'maia session turn wait ${turnId}'.`,
});

export const readTurnPrompt = (context: CommandContext) => {
  if (context.io.stdin === undefined)
    throw new CliArgumentError("Standard input is unavailable.");
  return context.io.stdin({
    label: "turn prompt",
    maxBytes: MAX_TURN_INPUT_BYTES,
    maxChunks: 1024,
  });
};

const waitForSentTurn = (
  context: CommandContext,
  sent: TurnSendResult,
): CommandEffect =>
  Effect.gen(function* () {
    const { waitTurns } = context.dependencies;
    if (waitTurns === undefined)
      throw new CliArgumentError("Turn wait is unavailable.");
    const waited = yield* waitTurns({
      mode: "all",
      timeoutMilliseconds: SEND_WAIT_MILLISECONDS,
      turnIds: [sent.turn.id],
    });
    if (!waited.ok)
      return reportError(waitFailure(sent.turn.id, waited.error), context);
    writeSuccess(
      {
        command: "turn.send",
        result: { ...summarizeTurnMutation(sent), wait: waited.value },
      } satisfies CliTurnMutation,
      context,
      formatTurnSend,
    );
    return turnWaitExitCode(waited.value);
  });

/**
 * The files of a send. The Session's policy gates them before the send; with
 * none named, no policy request goes out and the send does not change.
 */
const attachedFiles = (
  context: CommandContext,
  input: TurnSendArguments,
): CliNodeEffect<readonly TurnAttachmentUpload[]> =>
  Effect.gen(function* () {
    if (input.attach.length === 0) return { ok: true, value: [] } as const;
    const { showTurnAttachmentPolicy } = context.dependencies;
    if (showTurnAttachmentPolicy === undefined)
      throw new CliArgumentError("Turn attachments are unavailable.");
    const policy = yield* showTurnAttachmentPolicy(input.sessionId);
    return policy.ok
      ? yield* readTurnAttachments(input.attach, policy.value)
      : policy;
  });

/**
 * The send, at the revision the person named or else the Session's current
 * one, read last so that the fewest changes can land between it and the send.
 */
const sendAtRevision = (
  context: CommandContext,
  input: TurnSendArguments,
  {
    attachments,
    prompt,
  }: {
    readonly attachments: readonly TurnAttachmentUpload[];
    readonly prompt: string;
  },
): CliNodeEffect<TurnSendResult> => {
  const { sendTurn, showSession } = context.dependencies;
  return changeAtRevision(input.expectedRevision, {
    change: (expectedRevision) =>
      sendTurn({
        ...(attachments.length === 0 ? {} : { attachments }),
        ...(input.commandId === undefined
          ? {}
          : { commandId: input.commandId }),
        ...(input.now ? { delivery: "now" as const } : {}),
        expectedRevision,
        prompt,
        sessionId: input.sessionId,
      }),
    read: () => showSession(input.sessionId),
    retry: `session turn send --session ${input.sessionId} --prompt-stdin${input.now ? " --now" : ""}`,
    revisionOf: ({ session }) => ({ ok: true, value: session.revision }),
  });
};

/**
 * `maia session turn send --session <session-id>`: the message queues behind
 * the running turn, which is also what `--queue` says. With `--now` it reaches
 * the running turn instead: the executor adds it to that turn when it can
 * steer, otherwise the Node interrupts that turn and runs the message next;
 * `path` and `sourceTurnId` in the result say which. On an idle Session both
 * modes start the turn at once. A stopped or failed Session resumes first, and
 * an idle one starts, in the same Node operation. With `--wait` it then waits for that turn and
 * exits by its outcome, as `session turn wait` does. `--attach <path>` sends image files
 * with it. The Session's limits gate each file first, and a refused file stops
 * the send before any byte goes out. Without `--expected-revision` it reads
 * the Session's revision, then sends at it.
 */
export const runTurnSend = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const input = parseTurnSendArguments(tokens);
    const prompt = yield* readTurnPrompt(context);
    const attached = yield* attachedFiles(context, input);
    if (!attached.ok) return reportError(attached.error, context);
    const sent = yield* sendAtRevision(context, input, {
      attachments: attached.value,
      prompt,
    });
    if (!sent.ok || !input.wait)
      return writeNodeResult(sent, context, {
        toResult: (value): CliTurnMutation => ({
          command: "turn.send",
          result: summarizeTurnMutation(value),
        }),
        toText: formatTurnSend,
      });
    return yield* waitForSentTurn(context, sent.value);
  });

type TurnMutationArguments = {
  readonly commandId?: string;
  readonly expectedRevision: string;
  readonly turnId: string;
};

type RevisionOption =
  "--expected-session-revision" | "--expected-turn-revision";

/**
 * One turn and the revision the mutation compares; the option names which
 * revision. A mutation that reads new text requires `--prompt-stdin`.
 */
const parseTurnMutationArguments = (
  tokens: readonly string[],
  revisionOption: RevisionOption,
  readsPrompt = false,
): TurnMutationArguments => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id", revisionOption]),
    new Set(readsPrompt ? ["--prompt-stdin"] : []),
  );
  requirePositionals(parsed.positionals, 1);
  const [turnId] = parsed.positionals;
  if (turnId === undefined) {
    throw new CliArgumentError("The turn identifier is missing.");
  }
  if (readsPrompt && !parsed.flags.has("--prompt-stdin"))
    throw new CliArgumentError("Option '--prompt-stdin' is required.");
  const commandId = parsed.options.get("--command-id");
  return {
    expectedRevision: readRevisionOption(
      parsed.options.get(revisionOption),
      revisionOption,
    ),
    turnId,
    ...(commandId === undefined ? {} : { commandId }),
  };
};

/** `maia session turn interrupt <turn-id>`: it takes the Session's revision. */
export const runTurnInterrupt = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const input = parseTurnMutationArguments(
      tokens,
      "--expected-session-revision",
    );
    const result = yield* context.dependencies.interruptTurn(input);
    return writeNodeResult(result, context, {
      toResult: (value) => ({
        command: "turn.interrupt" as const,
        result: summarizeTurnMutation(value),
      }),
      toText: formatTurnMutation,
    });
  });

/**
 * `maia session turn cancel <turn-id>`: withdraws a queued turn at the turn's
 * own revision. When a turn started first, the outcome reads
 * `already_dispatched` and the turn keeps running; the exit code stays 0
 * because the Node answered.
 */
export const runTurnCancel = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const input = parseTurnMutationArguments(
      tokens,
      "--expected-turn-revision",
    );
    const { cancelTurn } = context.dependencies;
    if (cancelTurn === undefined)
      throw new CliArgumentError("Turn cancel is unavailable.");
    const result = yield* cancelTurn(input);
    return writeNodeResult(result, context, {
      toResult: (value) => ({
        command: "turn.cancel" as const,
        result: { ...summarizeTurnMutation(value), outcome: value.outcome },
      }),
      toText: formatTurnMutation,
    });
  });

/**
 * `maia session turn queue promote <turn-id>`: sends a queued turn now, as
 * `session turn send --now` sends a new one. When the turn left the queue
 * first, the outcome reads `already_dispatched` and nothing changes; the exit
 * code stays 0 because the Node answered.
 */
export const runTurnQueuePromote = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const input = parseTurnMutationArguments(
      tokens,
      "--expected-turn-revision",
    );
    const { promoteQueuedTurn } = context.dependencies;
    if (promoteQueuedTurn === undefined)
      throw new CliArgumentError("Turn promote is unavailable.");
    const result = yield* promoteQueuedTurn(input);
    return writeNodeResult(result, context, {
      toResult: (value) => ({
        command: "turn.queue.promote" as const,
        result: { ...summarizeTurnMutation(value), outcome: value.outcome },
      }),
      toText: formatTurnMutation,
    });
  });

/**
 * `maia session turn queue edit <turn-id> --prompt-stdin`: replaces the text
 * of a queued turn at the turn's own revision. The turn keeps its place and
 * its attachments. A turn that left the queue refuses with `turn_not_queued`.
 */
export const runTurnQueueEdit = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const edit = parseTurnMutationArguments(
      tokens,
      "--expected-turn-revision",
      true,
    );
    const { editQueuedTurn } = context.dependencies;
    if (editQueuedTurn === undefined)
      throw new CliArgumentError("Turn edit is unavailable.");
    const prompt = yield* readTurnPrompt(context);
    const result = yield* editQueuedTurn({ ...edit, prompt });
    return writeNodeResult(result, context, {
      toResult: (value) => ({
        command: "turn.queue.edit" as const,
        result: summarizeTurnMutation(value),
      }),
      toText: formatTurnMutation,
    });
  });

const showTurnQueue = (
  sessionId: string | undefined,
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    if (sessionId === undefined) {
      throw new CliArgumentError("The Session identifier is missing.");
    }
    const { listTurnQueue } = context.dependencies;
    if (listTurnQueue === undefined)
      throw new CliArgumentError("Turn queue is unavailable.");
    const result = yield* listTurnQueue(sessionId);
    return writeNodeResult(result, context, {
      toResult: (value): CliTurnQueue => ({
        command: "turn.queue.list",
        result: value,
      }),
      toText: formatTurnQueue,
    });
  });

/** `maia session turn queue <session-id>`: the running turn and the queued turns in dispatch order. */
export const runTurnQueue = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  const parsed = parseOptions(tokens, new Set());
  requirePositionals(parsed.positionals, 1);
  return showTurnQueue(parsed.positionals[0], context);
};

/** `maia session turn queue list --session <session-id>`: the same list, named as the other queue commands are. */
export const runTurnQueueList = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  const parsed = parseOptions(tokens, new Set(["--session"]));
  requirePositionals(parsed.positionals, 0);
  return showTurnQueue(parsed.options.get("--session"), context);
};

/** `maia session turn check <session-id>`: what a send to the Session may attach. */
export const runTurnAttachments = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set());
    requirePositionals(parsed.positionals, 1);
    const sessionId = parsed.positionals[0];
    if (sessionId === undefined) {
      throw new CliArgumentError("The Session identifier is missing.");
    }
    const { showTurnAttachmentPolicy } = context.dependencies;
    if (showTurnAttachmentPolicy === undefined)
      throw new CliArgumentError("Turn attachments are unavailable.");
    const result = yield* showTurnAttachmentPolicy(sessionId);
    return writeNodeResult(result, context, {
      toResult: (value): CliTurnAttachments => ({
        command: "turn.attachment.policy",
        result: value,
      }),
      toText: formatTurnAttachments,
    });
  });

/** `maia session turn read <session-id> --attachment <sha256>`: one file a turn of the Session carried. */
export const runTurnAttachmentRead = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set(["--attachment"]));
    requirePositionals(parsed.positionals, 1);
    const sessionId = parsed.positionals[0];
    const sha256 = parsed.options.get("--attachment");
    if (sessionId === undefined || sha256 === undefined)
      throw new CliArgumentError(
        "Name the Session and the file's digest with '--attachment'.",
      );
    const { readTurnAttachment } = context.dependencies;
    if (readTurnAttachment === undefined)
      throw new CliArgumentError("Turn attachments are unavailable.");
    const result = yield* readTurnAttachment(sessionId, sha256);
    return writeNodeResult(result, context, {
      toResult: (value): CliTurnAttachmentRead => ({
        command: "turn.attachment.read",
        result: value,
      }),
      toText: formatTurnAttachmentRead,
    });
  });

type TurnShowArguments = {
  readonly includeContent: boolean;
  /** A turn ID, or the Session whose newest turn `--latest` shows. */
  readonly target:
    | { readonly sessionId: string; readonly type: "latest" }
    | { readonly turnId: string; readonly type: "turn" };
};

const parseTurnShowArguments = (
  tokens: readonly string[],
): TurnShowArguments => {
  const parsed = parseOptions(
    tokens,
    new Set(["--session"]),
    new Set(["--include-content", "--latest"]),
  );
  const includeContent = parsed.flags.has("--include-content");
  const sessionId = parsed.options.get("--session");
  if (sessionId !== undefined || parsed.flags.has("--latest")) {
    if (sessionId === undefined || !parsed.flags.has("--latest"))
      throw new CliArgumentError("Use '--session' and '--latest' together.");
    requirePositionals(parsed.positionals, 0);
    return { includeContent, target: { sessionId, type: "latest" } };
  }
  requirePositionals(parsed.positionals, 1);
  const turnId = parsed.positionals[0];
  if (turnId === undefined) {
    throw new CliArgumentError("The turn identifier is missing.");
  }
  return { includeContent, target: { turnId, type: "turn" } };
};

type TurnTerminalProjection = {
  readonly failure?: FailureDetail;
  readonly failureReason?: string;
  readonly harness?: string;
  readonly model?: string;
  readonly reportedCostUsd?: number;
  readonly responseBytes?: number;
  readonly tokenUsage?: TurnTokenUsage;
};

const turnTerminalProjection = (
  turn: TurnShowResult["turn"],
): TurnTerminalProjection => {
  if (turn.state === "completed") {
    return {
      ...(turn.harness === undefined ? {} : { harness: turn.harness }),
      ...(turn.model === undefined ? {} : { model: turn.model }),
      ...(turn.reportedCostUsd === undefined
        ? {}
        : { reportedCostUsd: turn.reportedCostUsd }),
      responseBytes: utf8.encode(turn.responseText).byteLength,
      ...(turn.tokenUsage === undefined ? {} : { tokenUsage: turn.tokenUsage }),
    };
  }
  return turn.state === "failed" || turn.state === "outcome-unknown"
    ? {
        ...(turn.failure === undefined ? {} : { failure: turn.failure }),
        failureReason: turn.failureReason,
      }
    : {};
};

const projectTurnWithoutContent = (
  value: TurnShowResult,
): CliTurnShow["result"] => ({
  contentIncluded: false as const,
  method: value.method,
  turn: {
    id: value.turn.id,
    inputBytes: utf8.encode(value.turn.input.text).byteLength,
    revision: value.turn.revision,
    sessionId: value.turn.sessionId,
    sessionRevision: value.turn.sessionRevision,
    state: value.turn.state,
    ...turnTerminalProjection(value.turn),
  },
});

const summarizeTurnShow = (value: TurnShowResult, includeContent: boolean) =>
  includeContent
    ? { ...value, contentIncluded: true as const }
    : projectTurnWithoutContent(value);

/** The turn to show: the one named, or the Session's newest with output; none when it has no such turn. */
const turnToShow = (
  context: CommandContext,
  target: TurnShowArguments["target"],
): CliNodeEffect<TurnShowResult | undefined> => {
  const { showSession, showTurn } = context.dependencies;
  if (target.type === "turn") return showTurn(target.turnId);
  return Effect.flatMap(
    showSession(target.sessionId),
    (shown): CliNodeEffect<TurnShowResult | undefined> => {
      if (!shown.ok)
        return Effect.succeed({ error: shown.error, ok: false as const });
      const { latestTurnId } = shown.value.session;
      return latestTurnId === undefined
        ? Effect.succeed({ ok: true as const, value: undefined })
        : showTurn(latestTurnId);
    },
  );
};

/**
 * `maia session turn show <turn-id>` or `--session <session-id> --latest`
 * (the Session's newest turn that has output; an empty result when it has
 * none): its usage, and its text with `--include-content`.
 */
export const runTurnShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const input = parseTurnShowArguments(tokens);
    const result = yield* turnToShow(context, input.target);
    return writeNodeResult(result, context, {
      toResult: (value): CliTurnShow => ({
        command: "turn.show",
        result:
          value === undefined
            ? { contentIncluded: false, method: "turn.show" }
            : summarizeTurnShow(value, input.includeContent),
      }),
      toText: formatTurnShow,
    });
  });

const parseTurnWaitArguments = (tokens: readonly string[]): WaitTurnsInput => {
  const parsed = parseOptions(
    tokens,
    new Set(["--timeout"]),
    new Set(["--any"]),
  );
  if (
    parsed.positionals.length === 0 ||
    parsed.positionals.length > MAX_TURN_WAIT_IDS
  )
    throw new CliArgumentError(
      `Wait for 1 to ${String(MAX_TURN_WAIT_IDS)} turns.`,
    );
  return {
    mode: parsed.flags.has("--any") ? "any" : "all",
    timeoutMilliseconds:
      readWaitTimeoutSeconds(parsed.options.get("--timeout")) * 1000,
    turnIds: parsed.positionals,
  };
};

/**
 * Blocks until every (or, with --any, one) listed turn settles or the
 * timeout ends; a failed turn exits non-zero.
 */
export const runTurnWait = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const input = parseTurnWaitArguments(tokens);
    const { waitTurns } = context.dependencies;
    if (waitTurns === undefined)
      throw new CliArgumentError("Turn wait is unavailable.");
    const result = yield* waitTurns(input);
    const code = writeNodeResult(result, context, {
      toResult: (value): CliTurnWait => ({
        command: "turn.wait",
        result: value,
      }),
      toText: formatTurnWait,
    });
    return result.ok ? turnWaitExitCode(result.value) : code;
  });

type Confirmed = TurnSteerConfirmResult;

/**
 * The prompt arrives on standard input, so no person can answer a prompt:
 * `--prompt-stdin --dry-run` previews, `--confirm-stdin` confirms that preview
 * piped back, and `--prompt-stdin --yes` does both.
 */
const readSteerMode = (
  flags: ReadonlySet<string>,
): Exclude<TwoPhaseMode, "prompt"> => {
  const mode = requestedTwoPhaseMode(flags);
  const prompt = flags.has("--prompt-stdin");
  if (mode === "confirm-stdin" && prompt)
    throw new CliArgumentError(
      "Use one of '--prompt-stdin' or '--confirm-stdin'.",
    );
  if (mode === undefined)
    throw new CliArgumentError(
      "Preview with '--prompt-stdin --dry-run', pipe that preview to '--confirm-stdin', or confirm at once with '--prompt-stdin --yes'.",
    );
  if (mode !== "confirm-stdin" && !prompt)
    throw new CliArgumentError("Option '--prompt-stdin' is required.");
  return mode;
};

/** A piped preview carries its turn, prompt, revision and command ID. */
const requirePipedAlone = ({ options, positionals }: ParsedOptions): void => {
  if (positionals.length > 0 || options.size > 0)
    throw new CliArgumentError(
      "A piped preview carries its turn, prompt, revision and command ID: give '--confirm-stdin' alone.",
    );
};

const summarizeSteer = (value: Confirmed): CliTurnSteer => ({
  command: "turn.steer.confirm",
  result: {
    ...summarizeTurnMutation(value),
    path: value.path,
    sourceState: value.source.state,
    sourceTurnId: value.source.id,
  },
});

const previewSteer = (
  parsed: ParsedOptions,
  context: CommandContext,
  previewTurnSteer: TurnSteer["previewTurnSteer"],
) =>
  Effect.gen(function* () {
    const commandId = yield* commandIdentifier(
      parsed.options.get("--command-id"),
    );
    const expectedRevision = readRevisionOption(
      parsed.options.get("--expected-session-revision"),
      "--expected-session-revision",
    );
    const prompt = yield* readTurnPrompt(context);
    return yield* previewTurnSteer({
      commandId,
      expectedRevision,
      input: { text: prompt, type: "text" },
      turnId: parsed.positionals[0] ?? "",
    });
  });

const writeSteerConfirm = (
  result: CliNodeResult<Confirmed>,
  context: CommandContext,
) =>
  writeNodeResult(result, context, {
    toResult: summarizeSteer,
    toText: formatTurnSteer,
  });

const writeSteerPreview = (
  result: CliNodeResult<TurnSteerPreviewResult>,
  context: CommandContext,
) =>
  writeNodeResult(result, context, {
    toResult: (value): CliTurnSteerPreview => ({
      command: "turn.steer.preview",
      result: value,
    }),
    toText: formatTurnSteerPreview,
  });

/**
 * `maia session turn steer <turn-id> --expected-session-revision <revision>
 * --prompt-stdin`: a preview, then a confirmation that sends the prompt as the
 * next turn and ends the running one. The preview names the path the executor
 * takes; the fallback discards the running turn's in-flight work, so the Node
 * refuses it until a person has confirmed that preview.
 */
export const runTurnSteer = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id", "--expected-session-revision"]),
    new Set([...TWO_PHASE_FLAGS, "--prompt-stdin"]),
  );
  const mode = readSteerMode(parsed.flags);
  const { confirmTurnSteer, previewTurnSteer } = context.dependencies;
  if (confirmTurnSteer === undefined || previewTurnSteer === undefined)
    throw new CliArgumentError("Turn steer is unavailable.");
  if (mode === "confirm-stdin") requirePipedAlone(parsed);
  else requirePositionals(parsed.positionals, 1);
  return runTwoPhase({
    confirm: (preview) =>
      Effect.flatMap(
        confirmParameters(turnSteerConfirmParametersSchema, preview, ["path"]),
        confirmTurnSteer,
      ),
    context,
    mode,
    preview: () => previewSteer(parsed, context, previewTurnSteer),
    writeConfirm: (result) => writeSteerConfirm(result, context),
    writePreview: (result) => writeSteerPreview(result, context),
  });
};
