import {
  BOARD_SCHEMA_VERSION,
  BOARD_TASK_STATE_OF_LEDGER_STATE,
  type BoardActor,
  boardActorSchema,
  type BoardTask,
  type BoardTaskState,
  type BoardTaskSummary,
  MAX_BOARD_TASK_TITLE_LENGTH,
  type RunLedgerTaskSummary,
} from "@maiaos/protocol";
import { Schema } from "effect";

import type { TaskRow } from "./tasks.js";

export const decodeJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Unknown),
);

const labelsSchema = Schema.Array(
  Schema.Struct({ key: Schema.String, value: Schema.String }),
);

export const decodeLabels = Schema.decodeUnknownSync(labelsSchema);

const decodeNeeds = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Array(Schema.String)),
);

export const decodeBody = Schema.decodeUnknownSync(
  Schema.Struct({ labelsJson: Schema.String, text: Schema.String }),
);

export const parseActor = (json: string): BoardActor =>
  boardActorSchema.parse(decodeJson(json));

/** The first line with text, cut to whole characters within the title bound in UTF-16 code units. */
export const titleOf = (text: string): string => {
  const line = text
    .split("\n")
    .map((part) => part.trim())
    .find((part) => part.length > 0);
  return line === undefined
    ? "untitled"
    : Array.from(line, (character) => character).reduce(
        (kept, character) =>
          kept.length + character.length <= MAX_BOARD_TASK_TITLE_LENGTH
            ? kept + character
            : kept,
        "",
      );
};

/** A Run ledger task's board state, from the ledger's own derivation. */
export type LedgerStates = (runId: string, taskId: string) => BoardTaskState;

/** One Run's task states as the ledger derives them; the Node passes the ledger's reader in. */
export type LedgerRunStates = (
  runId: string,
) => ReadonlyMap<string, RunLedgerTaskSummary["state"]>;

export const makeLedgerStates = (readRun: LedgerRunStates): LedgerStates => {
  const runs = new Map<string, ReturnType<LedgerRunStates>>();
  return (runId, taskId) => {
    const states = runs.get(runId) ?? readRun(runId);
    runs.set(runId, states);
    return BOARD_TASK_STATE_OF_LEDGER_STATE[states.get(taskId) ?? "blocked"];
  };
};

const decodeState = Schema.decodeUnknownSync(
  Schema.Literals([
    "triage",
    "waiting",
    "ready",
    "claimed",
    "in_review",
    "blocked",
    "completed",
    "failed",
    "cancelled",
  ]),
);

export const taskState = (
  row: Pick<TaskRow, "effectiveState" | "id" | "runId">,
  ledger: LedgerStates,
): BoardTaskState =>
  row.runId === null
    ? decodeState(row.effectiveState)
    : ledger(row.runId, row.id);

/** A live board claim: a claimed or in-review task's claimant and, on a lease claim, its lease; a Run ledger task shows none. */
const claimOf = (
  row: TaskRow,
  state: BoardTaskState,
): Pick<BoardTaskSummary, "claim"> => {
  const { claimantJson, claimedAt, leaseExpiresAt, runId } = row;
  if (
    (state !== "claimed" && state !== "in_review") ||
    runId !== null ||
    claimantJson === null ||
    claimedAt === null
  )
    return {};
  const claimant = parseActor(claimantJson);
  return {
    claim:
      leaseExpiresAt === null
        ? { binding: "session", claimant, claimedAt }
        : { binding: "lease", claimant, claimedAt, leaseExpiresAt },
  };
};

export const projectSummary = (
  row: TaskRow,
  ledger: LedgerStates,
): BoardTaskSummary => {
  const state = taskState(row, ledger);
  const needs = decodeNeeds(row.needsJson);
  return {
    ...(row.assignee === null ? {} : { assignee: row.assignee }),
    ...(row.authorJson === null ? {} : { author: parseActor(row.authorJson) }),
    ...claimOf(row, state),
    createdAt: row.createdAt,
    id: row.id,
    labels: decodeLabels(decodeJson(row.labelsJson)),
    ...(needs.length === 0 ? {} : { needs }),
    ownedBy: row.runId === null ? "board" : "run-ledger",
    path: row.path,
    ...(row.personAssignee === null
      ? {}
      : { personAssignee: row.personAssignee }),
    priority: row.priority ?? "normal",
    revision: String(row.revision ?? row.ledgerRevision ?? 1),
    schemaVersion: BOARD_SCHEMA_VERSION,
    state,
    title: titleOf(row.text),
    updatedAt: row.updatedAt ?? row.ledgerUpdatedAt ?? row.createdAt,
    workspaceId: row.workspaceId,
  };
};

/** A completed task's result or a failed task's reason. */
const outcomeOf = (
  outcome: null | string,
  state: BoardTaskState,
): Pick<BoardTask, "reason" | "result"> => {
  if (outcome === null) return {};
  if (state === "completed") return { result: outcome };
  return state === "failed" ? { reason: outcome } : {};
};

export const projectTask = (row: TaskRow, ledger: LedgerStates): BoardTask => {
  const summary = projectSummary(row, ledger);
  return {
    ...summary,
    ...outcomeOf(row.outcome, summary.state),
    text: row.text,
  };
};
