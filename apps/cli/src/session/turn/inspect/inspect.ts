import {
  type FailureDetail,
  MAX_TURN_WAIT_IDS,
  type TurnShowResult,
  type TurnTokenUsage,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  parseOptions,
  readWaitTimeoutSeconds,
  requirePositionals,
  writeNodeResult,
} from "../../../command-line/index.js";
import type { CliNodeEffect } from "../../../local-node/index.js";
import type { WaitTurnsInput } from "../client/index.js";
import type {
  CliTurnAttachmentRead,
  CliTurnAttachments,
  CliTurnQueue,
  CliTurnShow,
  CliTurnWait,
} from "../output/index.js";
import {
  formatTurnAttachmentRead,
  formatTurnAttachments,
  formatTurnQueue,
  formatTurnShow,
  formatTurnWait,
  turnWaitExitCode,
} from "../output/index.js";

const utf8 = new TextEncoder();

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
