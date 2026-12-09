import type { Session, SessionListResult } from "@maiaos/sdk";

import { RECOVERY_STOPPED, STATE_WORDS } from "../words";

/** What the Node says a Session is doing: the `status` of a Session record. */
export type SessionStatus = NonNullable<Session["status"]>;

/** What the Node flags a listed Session for: an `attention` value of `session.list`. */
export type SessionAttention = NonNullable<
  SessionListResult["attention"]
>[number]["attention"];

/** A listed Session's open goal: its state and the start of its text. */
export type SessionListGoal = Omit<
  NonNullable<SessionListResult["goals"]>[number],
  "sessionId"
>;

/** A Session as the page holds it: the record, and the attention flag `session.list` gave it. */
export type SessionEntry = {
  readonly attention?: SessionAttention;
  /** The Session's open goal as `session.list` carries it: its state and the start of its text. */
  readonly goal?: SessionListGoal;
  readonly session: Session;
};

/** The four sections of Threads, in the order the page shows them. */
export const THREAD_BUCKETS = ["needsYou", "working", "idle", "done"] as const;

export type ThreadBucket = (typeof THREAD_BUCKETS)[number];

/** Why a Session needs a person: it waits on an answer (`input`) or it cannot go on (`blocked`). */
export type SessionMark = "blocked" | "input";

type Reading = { readonly bucket: ThreadBucket; readonly mark?: SessionMark };

/**
 * Where each status lands. A record over every status literal of the
 * protocol: a status added there fails the type check here, and the
 * `buckets.test.ts` guard fails the tests, until it has a bucket.
 */
const BY_STATUS: Readonly<Record<SessionStatus, Reading>> = {
  approval: { bucket: "needsYou", mark: "input" },
  compacting: { bucket: "working" },
  done: { bucket: "done" },
  ended: { bucket: "done" },
  error: { bucket: "needsYou", mark: "blocked" },
  idle: { bucket: "idle" },
  question: { bucket: "needsYou", mark: "input" },
  ["rate_limited"]: { bucket: "needsYou", mark: "blocked" },
  starting: { bucket: "working" },
  unknown: { bucket: "idle" },
  waiting: { bucket: "idle" },
  working: { bucket: "working" },
};

/**
 * What an attention value asks of a person. Every value but `settled_unreviewed`
 * needs one; that one marks a Session that settled and awaits a look, so the Session counts as done.
 */
const BY_ATTENTION: Readonly<
  Record<SessionAttention, "settled" | SessionMark>
> = {
  ["approval_pending"]: "input",
  failed: "blocked",
  question: "input",
  ["settled_unreviewed"]: "settled",
  stalled: "blocked",
  ["turn_failed"]: "blocked",
};

/** The status a record without one reads as, from its lifecycle state. */
const STATUS_BY_STATE: Readonly<Record<Session["state"], SessionStatus>> = {
  failed: "error",
  idle: "idle",
  interrupted: "idle",
  recovering: "working",
  running: "working",
  starting: "starting",
  stopped: "ended",
  stopping: "working",
  ["waiting-approval"]: "approval",
};

export const statusOf = ({ state, status }: Session): SessionStatus =>
  status ?? STATUS_BY_STATE[state];

/**
 * A Session the Node relaunches after a restart, a crash or an update. The
 * Node reports its status as `starting`, so the state alone tells it apart.
 * One that stopped retrying carries a `recovery` reason and needs a person.
 */
export const recoveryOf = ({
  recovery,
  state,
}: Session): "recovering" | "stopped" | undefined => {
  if (state !== "recovering") return undefined;
  return recovery === undefined ? "recovering" : "stopped";
};

/** A Session has settled when it stopped, its worktree left the active state, or the Node flags it settled and unreviewed. */
const isSettled = ({ attention, session }: SessionEntry): boolean =>
  session.state === "stopped" ||
  (session.worktree !== undefined && session.worktree.state !== "active") ||
  (attention !== undefined && BY_ATTENTION[attention] === "settled");

/**
 * A plan-mode Session whose last turn finished waits on the person: in plan
 * mode the executor writes a plan and stops, and nothing goes on until the
 * person approves it with their next message. The Node records no prompt for
 * it, so the record's permission mode, status and last turn say it.
 */
export const isPlanWaiting = ({ session }: SessionEntry): boolean =>
  session.permission === "plan" &&
  statusOf(session) === "idle" &&
  session.latestTurnState === "completed";

/** What a person must do for this Session, or `undefined` when it needs nothing. */
export const markOf = (entry: SessionEntry): SessionMark | undefined => {
  const { attention, session } = entry;
  const fromStatus = BY_STATUS[statusOf(session)].mark;
  if (fromStatus !== undefined) return fromStatus;
  if (recoveryOf(session) === "stopped") return "blocked";
  if (isPlanWaiting(entry)) return "input";
  const fromAttention =
    attention === undefined ? undefined : BY_ATTENTION[attention];
  return fromAttention === "settled" ? undefined : fromAttention;
};

/**
 * The one section a Session belongs to. It needs you when it waits on an
 * answer or cannot go on; it counts as done when its status says so or it settled;
 * otherwise its status says whether it works or waits for the next message.
 */
export const bucketOf = (entry: SessionEntry): ThreadBucket => {
  if (markOf(entry) !== undefined) return "needsYou";
  return isSettled(entry) ? "done" : BY_STATUS[statusOf(entry.session)].bucket;
};

const INPUT_REASONS = {
  approval: "Approval needed",
  plan: "Plan ready for your approval",
  question: "Asked you a question",
} as const;

const isApproval = ({ attention, session }: SessionEntry): boolean =>
  statusOf(session) === "approval" || attention === "approval_pending";

/** What a Session that waits on an answer waits on: an approval, a plan to approve, or a question. */
export const inputKindOf = (
  entry: SessionEntry,
): keyof typeof INPUT_REASONS | undefined => {
  if (markOf(entry) !== "input") return undefined;
  if (isApproval(entry)) return "approval";
  return isPlanWaiting(entry) ? "plan" : "question";
};

/**
 * A failure in plain words: a Node that turned the work away for its limits
 * says so, any other says it stopped. The Node's own words, which can be a
 * raw error, go to `failureDetailOf` for a tooltip or a details view.
 */
const failureLineOf = (
  { attention, session }: SessionEntry,
  code = session.failure?.code,
): string => {
  if (recoveryOf(session) === "stopped") return RECOVERY_STOPPED;
  if (code === "saturated") return `${STATE_WORDS.failed}: the Node was busy`;
  if (code === "model_rejected")
    return `${STATE_WORDS.failed}: the provider does not serve ${
      session.executor?.model === undefined
        ? "this model"
        : `model '${session.executor.model}'`
    }`;
  return attention === "stalled"
    ? "Stalled without progress"
    : STATE_WORDS.failed;
};

/** The Node's own words for why a Session stopped, when it gave them; a details view or tooltip shows them, never a title. */
export const failureDetailOf = (entry: SessionEntry): string | undefined =>
  markOf(entry) === "blocked"
    ? (entry.session.failure ?? entry.session.recovery)?.message
    : undefined;

/**
 * Why a Session needs you, in the person's words; `undefined` for a Session
 * that does not. A failed turn's code, when the page read it, names the
 * cause the record leaves out.
 */
export const reasonOf = (
  entry: SessionEntry,
  turnFailureCode?: string,
): string | undefined => {
  const mark = markOf(entry);
  const input = inputKindOf(entry);
  if (input !== undefined) return INPUT_REASONS[input];
  if (mark === "blocked")
    return failureLineOf(entry, entry.session.failure?.code ?? turnFailureCode);
  return undefined;
};

/** What a Session in the Ready section says: it waits for the next message. */
export const IDLE_REASON = STATE_WORDS.ready;
