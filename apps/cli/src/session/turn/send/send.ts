import {
  MAX_TURN_INPUT_BYTES,
  type TurnAttachmentUpload,
  type TurnSendResult,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  parseOptionsWith,
  readOptionalRevision,
  reportError,
  requirePositionals,
  writeNodeResult,
  writeSuccess,
} from "../../../command-line/index.js";
import {
  changeAtRevision,
  type CliNodeEffect,
} from "../../../local-node/index.js";
import type { CliTurnMutation } from "../output/index.js";
import {
  formatTurnSend,
  summarizeTurnMutation,
  turnWaitExitCode,
} from "../output/index.js";

import { readTurnAttachments } from "./attachments.js";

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
