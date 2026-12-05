import type { DatabaseSync } from "node:sqlite";

import type { SessionStatus } from "@maiaos/protocol";

import type { ActivityState } from "./activity.js";

/**
 * The newest turn that ran: a turn that never ran (queued, dispatching, or
 * failed before the harness took it) never counts. The Session list and show
 * select the same turn.
 */
export const RAN_TURN_FILTER = `state NOT IN ('queued', 'dispatching')
    AND NOT (state = 'failed' AND runtime_turn_id IS NULL)`;

/**
 * A turn withdrawn from the queue or ended by a stop before it ran: it never
 * failed anything. A runtime's refused start stays an attempt.
 */
export const WITHDRAWN_TURN = `(state = 'failed' AND runtime_turn_id IS NULL
      AND failure_reason IS NOT 'runtime_failed')`;

/**
 * The newest attempt the status follows: a turn that ran, or one a runtime
 * refused to start. A refused start failed the work, so it reads as an error
 * until accepted work supersedes it. A withdrawn turn does not count.
 */
export const ATTEMPT_FILTER = `state NOT IN ('queued', 'dispatching')
    AND NOT ${WITHDRAWN_TURN}`;

/** The earliest pending prompt that is still live. */
export type StatusPrompt = {
  readonly approvalId: string;
  /** Whether the prompt asks a question rather than a decision. */
  readonly question: boolean;
};

/** The facts that decide a Session's status. */
export type StatusFacts = {
  readonly hasActiveTurn: boolean;
  /** How the newest turn that ran ended; absent until one ran. */
  readonly latestTurnState?: string;
  readonly prompt?: StatusPrompt;
  /** What the running turn's harness reported last, as stored; absent when none. */
  readonly signal?: string;
  readonly state: ActivityState;
};

/**
 * What a harness reported about its running turn. `unknown` is a status-bearing
 * report this version cannot read.
 */
export type TurnSignal = "compacting" | "rate_limited" | "unknown";

/** One change to a running turn's signal; `clear` removes that signal alone. */
export type TurnSignalChange =
  { readonly clear: TurnSignal } | { readonly set: TurnSignal };

/** A Session's status, and the approval it waits on when `question` or `approval`. */
export type StatusValue = {
  readonly approvalId?: string;
  readonly status: SessionStatus;
};

const lifecycleStatus = (state: ActivityState): SessionStatus | undefined => {
  switch (state) {
    case "failed":
      return "error";
    case "recovering":
    case "starting":
      return "starting";
    case "stopped":
    case "stopping":
      return "ended";
    case "idle":
    case "interrupted":
    case "running":
    case "waiting-approval":
      return undefined;
    default:
      return state satisfies never;
  }
};

const signalStatus = (signal: string): SessionStatus =>
  signal === "compacting" || signal === "rate_limited" ? signal : "unknown";

const settledStatus = (facts: StatusFacts): SessionStatus => {
  if (facts.signal !== undefined) return signalStatus(facts.signal);
  if (facts.hasActiveTurn) return "working";
  if (facts.latestTurnState === "completed") return "done";
  return facts.latestTurnState === "failed" ? "error" : "idle";
};

/**
 * What a Session is doing, first match wins: its lifecycle (ended, failed or
 * starting, which hide every runtime fact), a prompt that waits for an
 * answer, a harness signal on the running turn, a turn that runs, then how the newest turn ended. `done` is an idle Session whose latest turn completed;
 * a failed, interrupted or outcome-unknown turn is never `done`.
 */
export const statusOf = (facts: StatusFacts): StatusValue => {
  const lifecycle = lifecycleStatus(facts.state);
  if (lifecycle !== undefined) return { status: lifecycle };
  if (facts.prompt !== undefined)
    return {
      approvalId: facts.prompt.approvalId,
      status: facts.prompt.question ? "question" : "approval",
    };
  return { status: settledStatus(facts) };
};

/** The earliest prompt of any kind that still waits for a person, if any. */
export const readFrontPrompt = (
  database: DatabaseSync,
  sessionId: string,
  now: string,
): StatusPrompt | undefined => {
  const row = database
    .prepare(
      `SELECT approval_id AS approvalId, kind FROM session_approvals
       WHERE session_id = ? AND status = 'pending' AND expires_at > ?
       ORDER BY created_at, approval_id LIMIT 1`,
    )
    .get(sessionId, now);
  return typeof row?.approvalId === "string"
    ? { approvalId: row.approvalId, question: row.kind === "question" }
    : undefined;
};

/** The signal the running turn's harness reported last, if it reported one. */
export const readRunningSignal = (
  database: DatabaseSync,
  sessionId: string,
): string | undefined => {
  const row = database
    .prepare(
      `SELECT signal FROM session_turns
       WHERE session_id = ? AND state = 'running' AND signal IS NOT NULL
       ORDER BY sequence DESC LIMIT 1`,
    )
    .get(sessionId);
  return typeof row?.signal === "string" ? row.signal : undefined;
};

/** How the newest attempt ended or is going, if there was one. */
export const readLatestTurnState = (
  database: DatabaseSync,
  sessionId: string,
): string | undefined => {
  const row = database
    .prepare(
      `SELECT state FROM session_turns WHERE session_id = ? AND ${ATTEMPT_FILTER}
       ORDER BY sequence DESC LIMIT 1`,
    )
    .get(sessionId);
  return typeof row?.state === "string" ? row.state : undefined;
};

/** The newest attempt's turn, which a Session's outcome names. */
export const readLatestTurnId = (
  database: DatabaseSync,
  sessionId: string,
): string | undefined => {
  const row = database
    .prepare(
      `SELECT turn_id AS turnId FROM session_turns WHERE session_id = ? AND ${ATTEMPT_FILTER}
       ORDER BY sequence DESC LIMIT 1`,
    )
    .get(sessionId);
  return typeof row?.turnId === "string" ? row.turnId : undefined;
};

/** The identity a checkpoint compares: the status and the prompt it names. */
export const statusKey = (value: null | StatusValue | undefined): string =>
  value === null || value === undefined
    ? ""
    : `${value.status}:${value.approvalId ?? ""}`;
