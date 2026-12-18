import {
  type CommandReceipt,
  type FailureDetail,
  MAX_TURN_INPUT_BYTES,
  type SessionCreateParameters,
  type SessionStartParameters,
  type TurnSendParameters,
  type Workspace,
} from "@maiaos/protocol";

import type { LocalNodeClient } from "../client/index.js";
import type { MaiaError } from "../request/index.js";

/** One batch never exceeds what `session.observe` follows by ID. */
export const MAX_SESSION_CREATION_TASKS = 32;

/** What `session.create` takes for every Session of a batch. */
export type SessionCreationTemplate = Omit<
  SessionCreateParameters,
  "commandId" | "expectedRevision" | "workspaceId"
>;

/**
 * What a person or agent asked for. `lines` makes one Session per non-empty
 * line, with that line as its first turn; `whole` makes one Session with the
 * whole text, if any, as its first turn. A task has the bound of a turn
 * (`MAX_TURN_INPUT_BYTES`). Without `workspaceId` the batch runs in the
 * Project's first ready execution Workspace (see `orderExecutionWorkspaces`).
 * `defaults` takes the person's last-used harness, account, model and effort
 * in the Project (`session.defaults.show`) when `session` names no harness,
 * account, Agent or definition; a named model or effort still wins, and a
 * stale default fails the plan with the Node's refusal.
 */
export type SessionCreationInput = {
  readonly defaults?: true;
  readonly projectId?: string;
  readonly session: SessionCreationTemplate;
  readonly split: "lines" | "whole";
  readonly text: string;
  readonly workspaceId?: string;
};

export type SessionCreationItem = {
  /** Minted once; every retry sends the same IDs. */
  readonly commands: {
    readonly create: string;
    readonly send: string;
    readonly start: string;
  };
  readonly index: number;
  /** The task's 1-based line in the input text. */
  readonly line: number;
  readonly task?: string;
};

export type SessionCreationRefusal = {
  readonly line: number;
  readonly reason: "over_batch_limit" | "too_long";
};

/** The exact batch to run: its Workspace, items and their command IDs. */
export type SessionCreationPlan = {
  readonly items: readonly SessionCreationItem[];
  readonly refusals: readonly SessionCreationRefusal[];
  readonly session: SessionCreationTemplate;
  readonly workspaceId: string;
};

/**
 * `created`, `started` and `running` are steps on the way; an item settles
 * as `sent`, or as `started` when it has no task. `refused` carries the
 * reason; `unknown` means a step may have committed and a retry reconciles it.
 */
export type SessionCreationStage =
  | "created"
  | "pending"
  | "refused"
  | "running"
  | "sent"
  | "started"
  | "unknown";

export type SessionCreationOperation =
  "session.create" | "session.show" | "session.start" | "turn.send";

/** The Node's receipt of each step that committed, by step. */
export type SessionCreationReceipts = {
  readonly create?: CommandReceipt;
  readonly send?: CommandReceipt;
  readonly start?: CommandReceipt;
};

export type SessionCreationOutcome = {
  /**
   * Why the item stopped; `operationId` names the step that failed and
   * `commandId` its command, when that step is a mutation: the ID to
   * reconcile with `receipt.get` after an unknown outcome. `failure` is why
   * a Session that never ran failed, as `session.show` reports it.
   */
  readonly error?: MaiaError & {
    readonly commandId?: string;
    readonly failure?: FailureDetail;
    readonly operationId: SessionCreationOperation;
  };
  readonly index: number;
  /** Every mutation that committed ends in a receipt; a retry keeps them. */
  readonly receipts: SessionCreationReceipts;
  /**
   * The task of a send an earlier run committed, as the Node's turn holds
   * it, when this run found that send's receipt instead of sending: a later
   * retry settles the item for this task under the receipt's command, and
   * for no other.
   */
  readonly recoveredTask?: string;
  /** The requests already sent, replayed unchanged on retry. */
  readonly sent: {
    readonly create?: SessionCreateParameters;
    readonly send?: TurnSendParameters;
    readonly start?: SessionStartParameters;
  };
  readonly sessionId?: string;
  readonly stage: SessionCreationStage;
  readonly turnId?: string;
};

/** The Node operations a batch composes. */
export type SessionCreationClient = Pick<
  LocalNodeClient,
  | "createSession"
  | "getReceipt"
  | "listWorkspaces"
  | "sendTurn"
  | "showSession"
  | "startSession"
>;

/**
 * A Project's ready execution Workspaces, its main checkout first, then by
 * name. This orders a client's choice; the Node still validates the
 * Workspace of every Session it creates.
 */
export const orderExecutionWorkspaces = (
  workspaces: readonly Workspace[],
): readonly Workspace[] =>
  workspaces
    .filter((workspace) => workspace.state === "ready")
    .toSorted(
      (left, right) =>
        Number(right.kind === "local-main") -
          Number(left.kind === "local-main") ||
        left.name.localeCompare(right.name),
    );

const utf8 = new TextEncoder();

type TaskLine = { readonly line: number; readonly task?: string };

const taskLines = (input: SessionCreationInput): readonly TaskLine[] => {
  if (input.split === "whole") {
    const task = input.text.trim();
    return [{ line: 1, ...(task === "" ? {} : { task }) }];
  }
  return input.text
    .split(/\r?\n/u)
    .map((text, index) => ({ line: index + 1, task: text.trim() }))
    .filter((entry) => entry.task !== "");
};

const fits = (entry: TaskLine): boolean =>
  entry.task === undefined ||
  utf8.encode(entry.task).byteLength <= MAX_TURN_INPUT_BYTES;

/** The tasks within the bounds, and each refused line with its reason. */
export const splitTasks = (
  input: SessionCreationInput,
): {
  readonly accepted: readonly TaskLine[];
  readonly refusals: readonly SessionCreationRefusal[];
} => {
  const lines = taskLines(input);
  const fitting = lines.filter((entry) => fits(entry));
  const refusals: readonly SessionCreationRefusal[] = [
    ...lines
      .filter((entry) => !fits(entry))
      .map((entry) => ({ line: entry.line, reason: "too_long" as const })),
    ...fitting.slice(MAX_SESSION_CREATION_TASKS).map((entry) => ({
      line: entry.line,
      reason: "over_batch_limit" as const,
    })),
  ].toSorted((left, right) => left.line - right.line);
  return { accepted: fitting.slice(0, MAX_SESSION_CREATION_TASKS), refusals };
};

/** A settled item never runs again: a sent turn is never sent twice. */
export const sessionCreationSettled = (
  outcome: SessionCreationOutcome,
  item: SessionCreationItem,
): boolean =>
  outcome.stage === "sent" ||
  (outcome.stage === "started" && item.task === undefined);
