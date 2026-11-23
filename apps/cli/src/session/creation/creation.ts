import type {
  ProtocolError,
  SessionCreateParameters,
  SessionCreationOutcome,
  SessionCreationPlan,
} from "@maiaos/sdk";

import { CliArgumentError } from "../../command-line/input/index.js";

/**
 * Pure steps over a Session creation plan and its outcomes, shared by
 * `session create` and `session move`. This scope imports no command scope, so
 * a command that loads on demand can use it without joining the command-tree
 * cycle.
 */

/**
 * One task's Session as the CLI reports it: the Node's receipt of each step
 * that committed, and in `recovery` the command to reconcile.
 */
export type CliSessionTaskItem = {
  readonly error?: SessionCreationOutcome["error"];
  readonly line: number;
  readonly receipts: SessionCreationOutcome["receipts"];
  readonly recovery?: { readonly commandId: string };
  readonly sessionId?: string;
  readonly stage: SessionCreationOutcome["stage"];
  readonly turnId?: string;
};

/** The worktree a coding Session asks for: its base ref and, when named, its branch. */
export const toWorktreeRequest = ({
  baseRef,
  branch,
}: {
  readonly baseRef?: string;
  readonly branch?: string;
}): Pick<SessionCreateParameters, "worktree"> =>
  baseRef === undefined
    ? {}
    : { worktree: { baseRef, ...(branch === undefined ? {} : { branch }) } };

export const reportItem = (
  plan: SessionCreationPlan,
  outcome: SessionCreationOutcome,
): CliSessionTaskItem => {
  const commandId =
    outcome.stage === "unknown" ? outcome.error?.commandId : undefined;
  const { error, index, receipts, sessionId, stage, turnId } = outcome;
  return {
    ...(error === undefined ? {} : { error }),
    line: plan.items[index]?.line ?? 0,
    receipts,
    ...(commandId === undefined ? {} : { recovery: { commandId } }),
    ...(sessionId === undefined ? {} : { sessionId }),
    stage,
    ...(turnId === undefined ? {} : { turnId }),
  };
};

/** The longest command ID that still leaves room for its `.start` and `.send` steps. */
const MAX_TASK_COMMAND_ID_LENGTH = 122;

/** One task's steps take the caller's command ID, so a retry replays them. */
export const withCommandId = (
  plan: SessionCreationPlan,
  commandId: string | undefined,
): SessionCreationPlan => {
  if (commandId === undefined) return plan;
  if (plan.items.length !== 1)
    throw new CliArgumentError(
      "Option '--command-id' names one Session; the input holds several tasks.",
    );
  if (commandId.length > MAX_TASK_COMMAND_ID_LENGTH)
    throw new CliArgumentError(
      `Option '--command-id' takes at most ${String(MAX_TASK_COMMAND_ID_LENGTH)} characters with a first message.`,
    );
  return {
    ...plan,
    items: plan.items.map((item) => ({
      ...item,
      commands: {
        create: commandId,
        send: `${commandId}.send`,
        start: `${commandId}.start`,
      },
    })),
  };
};

/**
 * The first failed item as the batch's error: why its Session failed when
 * the Node said, else why the Node refused the step, else its code.
 */
export const batchError = (
  items: readonly CliSessionTaskItem[],
): ProtocolError | undefined => {
  const failed = items.find((item) => item.error !== undefined);
  if (failed?.error === undefined) return undefined;
  const { code, failure, kind, message, operationId, retryable } = failed.error;
  return {
    code: failure?.code ?? code ?? kind,
    message:
      failure?.message ??
      message ??
      `Line ${String(failed.line)} stopped at ${operationId}: ${code ?? kind}.`,
    retryable,
  };
};
