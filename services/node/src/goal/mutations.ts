import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  goalBudgetWithin,
  type GoalState,
  SESSION_PAUSED_ERROR_CODE,
  SESSION_ROLE_DENIED_ERROR_CODE,
  SESSION_SPAWN_WIDER_ERROR_CODE,
  type SessionGoal,
} from "@maiaos/protocol";
import { Option } from "effect";

import { commandReceiptFromPersisted } from "../command-receipt/storage/index.js";
import { reconcileBoardOf } from "../github/index.js";
import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import {
  commitCommandInCurrentTransaction,
  commitCommandWithMutation,
  findPersistedCommand,
  getAggregateRevision,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../storage/journal/index.js";

import {
  type GoalKernelRequest,
  type GoalMutationRequest,
  type GoalResult,
  type GoalStoreContext,
  SESSION_GOAL_AGGREGATE,
} from "./contract.js";
import { isPerson } from "./paused.js";
import {
  ENDED_GOAL_STATES,
  goalDigest,
  type GoalRecord,
  type GoalVersion,
  insertGoalVersion,
  readGoalRecord,
  requireGoalSession,
  requireSession,
} from "./records.js";

/** What a goal change reads and writes as: the pause's preview proofs aside. */
type GoalWriteContext = Omit<GoalStoreContext, "previewProofs">;

/** What one change writes: the row, the event and the small result the receipt keeps. */
type Prepared = {
  readonly apply: () => void;
  readonly eventPayload: Readonly<Record<string, unknown>>;
  readonly expectedRevision: bigint;
  /** The digest and revision. The journal caps a result at 64 KiB and a goal may be longer. */
  readonly result: Readonly<Record<string, string>>;
};

/** The changes that keep their own path; `goal.mark` runs through the kernel. */
type GoalLegacyMutationRequest = Exclude<
  GoalMutationRequest,
  GoalKernelRequest
>;

type Input<TMethod extends GoalMutationRequest["method"]> = Extract<
  GoalMutationRequest,
  { readonly method: TMethod }
>["parameters"];

/** The fields that name each change. The text counts, so the same command id with other text conflicts. */
const IDENTITY_FIELDS = {
  ["goal.clear"]: ["sessionId", "expectedRevision"],
  ["goal.mark"]: ["sessionId", "expectedRevision", "line", "evidence"],
  ["goal.set"]: ["sessionId", "text"],
  ["goal.transition"]: ["sessionId", "expectedRevision", "state"],
  ["goal.update"]: ["sessionId", "text", "expectedRevision"],
} as const satisfies Record<GoalMutationRequest["method"], readonly string[]>;

/** A definition of done and a budget count when given; a request without them keeps the digest it had before. */
const OPTIONAL_FIELDS = ["dod", "budget"] as const;

const canonicalInput = (request: GoalMutationRequest): readonly unknown[] => {
  const parameters: Readonly<Record<string, unknown>> = request.parameters;
  return [
    request.parameters.commandId,
    ...IDENTITY_FIELDS[request.method].map((field) => parameters[field]),
    ...OPTIONAL_FIELDS.flatMap((field) =>
      parameters[field] === undefined ? [] : [[field, parameters[field]]],
    ),
  ];
};

export const goalCommandIdentity = (
  actorId: string,
  request: GoalMutationRequest,
) => ({
  actorId,
  commandId: request.parameters.commandId,
  method: request.method,
  requestDigest: createHash("sha256")
    .update(
      JSON.stringify([
        "maia.goal/command/v1",
        actorId,
        request.method,
        canonicalInput(request),
      ]),
    )
    .digest("hex"),
});

const stale = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The Session goal changed since the expected revision.",
    true,
  );

const noGoal = () =>
  makeNodeRuntimeError("resource_not_found", "The Session has no goal.");

const nextRevision = (record?: GoalRecord): string =>
  (BigInt(record?.revision ?? "0") + 1n).toString();

/** The active goal at the revision the caller expects; a cleared or missing goal has nothing to change. */
const requireActive = (
  context: GoalWriteContext,
  parameters: { readonly expectedRevision: string; readonly sessionId: string },
): GoalRecord => {
  const record = readGoalRecord(context.database, parameters.sessionId);
  if (record?.goal === undefined) throw noGoal();
  if (record.revision !== parameters.expectedRevision) throw stale();
  return record;
};

type DodEntry = GoalVersion["dod"][number];

type SetValues = {
  readonly budget?: { readonly limit: number; readonly unit: "turns" };
  readonly digest: string;
  readonly dod: readonly DodEntry[];
  readonly now: string;
  readonly sessionId: string;
  readonly text: string;
};

const unmarked = (entries: readonly DodEntry[]): SessionGoal["dod"] =>
  entries.map(({ run, text }, index) => ({
    done: Option.getOrNull(Option.none()),
    line: index + 1,
    ...(run === undefined ? {} : { run }),
    text,
  }));

const dodJson = (entries: readonly DodEntry[]): string =>
  JSON.stringify(unmarked(entries));

/**
 * A new definition of done that keeps the proof it had: a line whose text and
 * check match an earlier line keeps that line's mark, each earlier line
 * lending its mark once. Every other line starts open.
 */
export const remarkDod = (
  previous: SessionGoal["dod"],
  entries: readonly DodEntry[],
): SessionGoal["dod"] => {
  const unused = [...previous];
  return unmarked(entries).map((line) => {
    const index = unused.findIndex(
      (earlier) => earlier.text === line.text && earlier.run === line.run,
    );
    if (index === -1) return line;
    const [earlier] = unused.splice(index, 1);
    return { ...line, done: earlier?.done ?? line.done };
  });
};

/**
 * Keeps the version a set or an update wrote, numbered from the row:
 * an insert starts at 1 and each later set or update moves it by one.
 */
const keepVersion = (
  database: DatabaseSync,
  values: Omit<GoalVersion, "version"> & { readonly sessionId: string },
): void => {
  const row = database
    .prepare("SELECT version FROM session_goals WHERE session_id = ?")
    .get(values.sessionId);
  insertGoalVersion(database, { ...values, version: Number(row?.version) });
};

const entriesOf = (dod: SessionGoal["dod"]): readonly DodEntry[] =>
  dod.map(({ run, text }) => (run === undefined ? { text } : { run, text }));

const insertGoal = (database: DatabaseSync, values: SetValues): void => {
  database
    .prepare(
      `INSERT INTO session_goals(session_id, revision, text, digest, set_at, updated_at,
         state, dod_json, budget_unit, budget_limit, budget_used)
       VALUES (?, 1, ?, ?, ?, ?, 'active', ?, ?, ?, 0)`,
    )
    .run(
      values.sessionId,
      values.text,
      values.digest,
      values.now,
      values.now,
      dodJson(values.dod),
      Option.getOrNull(Option.fromUndefinedOr(values.budget?.unit)),
      Option.getOrNull(Option.fromUndefinedOr(values.budget?.limit)),
    );
};

const requireChanged = (changed: { readonly changes: bigint | number }) => {
  if (changed.changes !== 1) throw stale();
};

type UpdateValues = {
  readonly digest: string;
  readonly dod: SessionGoal["dod"];
  readonly expectedRevision: string;
  readonly now: string;
  readonly sessionId: string;
  readonly setBy: string;
  readonly text: string;
};

/**
 * One compare-and-set on the revision, at the next version, which it keeps; a
 * row another change moved matches nothing.
 */
const replaceGoal = (database: DatabaseSync, values: UpdateValues): void => {
  requireChanged(
    database
      .prepare(
        `UPDATE session_goals SET revision = revision + 1, version = version + 1,
           text = ?, digest = ?, dod_json = ?, set_at = ?, updated_at = ?
         WHERE session_id = ? AND revision = ?`,
      )
      .run(
        values.text,
        values.digest,
        JSON.stringify(values.dod),
        values.now,
        values.now,
        values.sessionId,
        Number(values.expectedRevision),
      ),
  );
  keepVersion(database, {
    ...values,
    dod: entriesOf(values.dod),
    setAt: values.now,
  });
};

/** A set after a clear: a new goal, active, with its own lines and budget, at the next revision. */
const resetGoal = (
  database: DatabaseSync,
  values: SetValues & { readonly expectedRevision: string },
): void => {
  requireChanged(
    database
      .prepare(
        `UPDATE session_goals SET revision = revision + 1, version = version + 1,
           text = ?, digest = ?,
           set_at = ?, updated_at = ?, state = 'active', paused_by = NULL, dod_json = ?,
           budget_unit = ?, budget_limit = ?, budget_used = 0
         WHERE session_id = ? AND revision = ?`,
      )
      .run(
        values.text,
        values.digest,
        values.now,
        values.now,
        dodJson(values.dod),
        Option.getOrNull(Option.fromUndefinedOr(values.budget?.unit)),
        Option.getOrNull(Option.fromUndefinedOr(values.budget?.limit)),
        values.sessionId,
        Number(values.expectedRevision),
      ),
  );
};

/** One compare-and-set of the goal's state and lines; the text and the budget stay. */
const reviseGoal = (
  database: DatabaseSync,
  values: {
    readonly dod: SessionGoal["dod"];
    readonly expectedRevision: string;
    readonly now: string;
    readonly sessionId: string;
    readonly state: GoalState;
  },
): void => {
  requireChanged(
    database
      .prepare(
        `UPDATE session_goals SET revision = revision + 1, state = ?1, dod_json = ?2,
           updated_at = ?3,
           paused_by = CASE WHEN ?1 = 'paused' THEN paused_by END
         WHERE session_id = ?4 AND revision = ?5`,
      )
      .run(
        values.state,
        JSON.stringify(values.dod),
        values.now,
        values.sessionId,
        Number(values.expectedRevision),
      ),
  );
};

/** The same compare-and-set, leaving the row with no text and the revision moved on. */
const emptyGoal = (
  database: DatabaseSync,
  values: {
    readonly expectedRevision: string;
    readonly now: string;
    readonly sessionId: string;
  },
): void => {
  requireChanged(
    database
      .prepare(
        `UPDATE session_goals SET revision = revision + 1, text = NULL, digest = NULL,
           set_at = NULL, paused_by = NULL, updated_at = ?
         WHERE session_id = ? AND revision = ?`,
      )
      .run(values.now, values.sessionId, Number(values.expectedRevision)),
  );
};

const alreadySet = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The Session already has a goal; use goal update.",
  );

/** What a change of this kind leaves behind: its event, its receipt result and the revision it expects. */
const prepared = (input: {
  readonly apply: () => void;
  readonly change: "cleared" | "marked" | "set" | "transitioned" | "updated";
  readonly digest?: string;
  readonly line?: number;
  readonly previous?: GoalRecord;
  readonly sessionId: string;
  readonly state?: GoalState;
}): Prepared => {
  const revision = nextRevision(input.previous);
  return {
    apply: input.apply,
    eventPayload: {
      change: input.change,
      digest: Option.getOrNull(Option.fromUndefinedOr(input.digest)),
      ...(input.line === undefined ? {} : { line: input.line }),
      previousRevision: Option.getOrNull(
        Option.fromUndefinedOr(input.previous?.revision),
      ),
      revision,
      sessionId: input.sessionId,
      ...(input.state === undefined ? {} : { state: input.state }),
    },
    expectedRevision: BigInt(input.previous?.revision ?? "0"),
    result:
      input.digest === undefined
        ? { revision }
        : { digest: input.digest, revision },
  };
};

/** The first goal inserts the row; a goal set after a clear reuses it at its revision and its next version. */
const writeSet = (
  database: DatabaseSync,
  values: SetValues & { readonly setBy: string },
  record: GoalRecord | undefined,
): void => {
  if (record === undefined) insertGoal(database, values);
  else resetGoal(database, { ...values, expectedRevision: record.revision });
  keepVersion(database, {
    digest: values.digest,
    dod: values.dod,
    sessionId: values.sessionId,
    setAt: values.now,
    setBy: values.setBy,
    text: values.text,
  });
};

/**
 * A parent that sets its child's goal gives it no more turns than it has left
 * itself (D-363), checked for each child alone. A person, and a parent whose
 * goal has no budget, are not capped.
 */
const requireBudgetWithinParent = (
  context: GoalWriteContext,
  input: Input<"goal.set">,
): void => {
  if (context.actingSessionId === undefined) return;
  const parent = readGoalRecord(context.database, context.actingSessionId)?.goal
    ?.budget;
  const remaining =
    parent === undefined || parent === null
      ? undefined
      : parent.limit - parent.used;
  if (!goalBudgetWithin(input.budget?.limit, remaining))
    throw makeNodeRuntimeError(
      SESSION_SPAWN_WIDER_ERROR_CODE,
      "A child Session's goal budget cannot exceed its parent's remaining turns.",
    );
};

const prepareSet = (
  context: GoalWriteContext,
  input: Input<"goal.set">,
): Prepared => {
  requireGoalSession(context.database, input.sessionId);
  requireBudgetWithinParent(context, input);
  const record = readGoalRecord(context.database, input.sessionId);
  if (record?.goal !== undefined) throw alreadySet();
  const digest = goalDigest(input.text);
  const values = {
    ...(input.budget === undefined ? {} : { budget: input.budget }),
    digest,
    dod: input.dod ?? [],
    now: context.now,
    sessionId: input.sessionId,
    setBy: context.actorId,
    text: input.text,
  };
  return prepared({
    apply: () => {
      writeSet(context.database, values, record);
    },
    change: "set",
    digest,
    previous: record,
    sessionId: input.sessionId,
  });
};

/**
 * A pause a person confirmed holds until a person lifts it (D-364), and
 * nothing an agent does changes that goal meanwhile (D-376): a parent or any
 * other agent that updates, marks, moves or clears it gets `session_paused`.
 * A goal paused with `goal.transition` alone carries no marker and refuses
 * nobody.
 */
const requirePersonForMarkedPause = (
  context: GoalWriteContext,
  goal: SessionGoal | undefined,
): void => {
  if (goal?.pausedBy === undefined || isPerson(context)) return;
  throw makeNodeRuntimeError(
    SESSION_PAUSED_ERROR_CODE,
    "A person paused this goal; only a person changes, resumes, moves or clears it.",
  );
};

/** What an update writes: the text and lines it names, else the ones the goal has. */
const updatedValues = (
  context: GoalWriteContext,
  input: Input<"goal.update">,
  previous: SessionGoal,
): UpdateValues => {
  const text = input.text ?? previous.text;
  return {
    digest: goalDigest(text),
    dod:
      input.dod === undefined
        ? previous.dod
        : remarkDod(previous.dod, input.dod),
    expectedRevision: previous.revision,
    now: context.now,
    sessionId: input.sessionId,
    setBy: context.actorId,
    text,
  };
};

const prepareUpdate = (
  context: GoalWriteContext,
  input: Input<"goal.update">,
): Prepared => {
  requireGoalSession(context.database, input.sessionId);
  const current = requireActive(context, input);
  requirePersonForMarkedPause(context, current.goal);
  if (current.goal === undefined) throw noGoal();
  const values = updatedValues(context, input, current.goal);
  return prepared({
    apply: () => {
      replaceGoal(context.database, values);
    },
    change: "updated",
    digest: values.digest,
    previous: current,
    sessionId: input.sessionId,
  });
};

/** The goal at the expected revision, open: an ended goal stays ended until a clear. */
const requireOpen = (
  context: GoalWriteContext,
  parameters: { readonly expectedRevision: string; readonly sessionId: string },
): GoalRecord & { readonly goal: SessionGoal } => {
  const record = requireActive(context, parameters);
  const { goal } = record;
  if (goal === undefined) throw noGoal();
  if (ENDED_GOAL_STATES.has(goal.state))
    throw makeNodeRuntimeError(
      "storage_conflict",
      `The goal ended (${goal.state}); clear it and set a new one.`,
    );
  return { ...record, goal };
};

type OpenGoal = ReturnType<typeof requireOpen>;

/** The compare-and-set of the goal's lines and state at the revision the caller read. */
const reviseTo =
  (
    context: GoalWriteContext,
    current: OpenGoal,
    next: Pick<SessionGoal, "dod" | "state">,
  ) =>
  (): void => {
    reviseGoal(context.database, {
      ...next,
      expectedRevision: current.revision,
      now: context.now,
      sessionId: current.sessionId,
    });
  };

/** A line a mark may mark: one the goal holds, not done yet. */
const requireOpenLine = (goal: SessionGoal, number: number): void => {
  const target = goal.dod.find(({ line }) => line === number);
  if (target === undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      `The goal has no definition-of-done line ${String(number)}.`,
    );
  if (target.done !== null)
    throw makeNodeRuntimeError(
      "storage_conflict",
      `Definition-of-done line ${String(number)} is already done.`,
    );
};

/** A person or the parent marks one line done with its evidence; the line stays done. */
const prepareMark = (
  context: GoalWriteContext,
  input: Input<"goal.mark">,
): Prepared => {
  requireSession(context.database, input.sessionId);
  const current = requireOpen(context, input);
  requirePersonForMarkedPause(context, current.goal);
  requireOpenLine(current.goal, input.line);
  const done = {
    at: context.now,
    by: context.actorId,
    evidence: input.evidence,
  };
  return prepared({
    apply: reviseTo(context, current, {
      dod: current.goal.dod.map((line) =>
        line.line === input.line ? { ...line, done } : line,
      ),
      state: current.goal.state,
    }),
    change: "marked",
    digest: current.goal.digest,
    line: input.line,
    previous: current,
    sessionId: input.sessionId,
  });
};

/**
 * The moves a person or the parent makes. An open goal pauses, blocks and
 * resumes; it ends as done, failed or cancelled. `budget` is the Node's own
 * move, and an ended goal moves no more.
 */
const TRANSITIONS: Readonly<Record<GoalState, readonly GoalState[]>> = {
  active: ["paused", "blocked", "done", "failed", "cancelled"],
  blocked: ["active", "paused", "failed", "cancelled"],
  budget: [],
  cancelled: [],
  done: [],
  failed: [],
  paused: ["active", "blocked", "failed", "cancelled"],
};

/** A move the goal's state allows; `done` also needs every line marked. */
export const requireMove = (goal: SessionGoal, to: GoalState): void => {
  if (!TRANSITIONS[goal.state].includes(to))
    throw makeNodeRuntimeError(
      "storage_conflict",
      `A goal does not move from ${goal.state} to ${to}.`,
    );
  const open = goal.dod.filter(({ done }) => done === null);
  if (to === "done" && open.length > 0)
    throw makeNodeRuntimeError(
      "storage_conflict",
      `The goal is not done: definition-of-done line ${open.map(({ line }) => String(line)).join(", ")} has no evidence yet.`,
    );
};

const prepareTransition = (
  context: GoalWriteContext,
  input: Input<"goal.transition">,
): Prepared => {
  requireSession(context.database, input.sessionId);
  const current = requireOpen(context, input);
  requirePersonForMarkedPause(context, current.goal);
  requireMove(current.goal, input.state);
  return prepared({
    apply: reviseTo(context, current, {
      dod: current.goal.dod,
      state: input.state,
    }),
    change: "transitioned",
    digest: current.goal.digest,
    previous: current,
    sessionId: input.sessionId,
    state: input.state,
  });
};

const prepareClear = (
  context: GoalWriteContext,
  input: Input<"goal.clear">,
): Prepared => {
  requireSession(context.database, input.sessionId);
  const current = requireActive(context, input);
  requirePersonForMarkedPause(context, current.goal);
  return prepared({
    apply: () => {
      emptyGoal(context.database, {
        expectedRevision: current.revision,
        now: context.now,
        sessionId: input.sessionId,
      });
    },
    change: "cleared",
    previous: current,
    sessionId: input.sessionId,
  });
};

const prepare = (
  context: GoalWriteContext,
  request: GoalLegacyMutationRequest,
): Prepared => {
  switch (request.method) {
    case "goal.clear":
      return prepareClear(context, request.parameters);
    case "goal.set":
      return prepareSet(context, request.parameters);
    case "goal.transition":
      return prepareTransition(context, request.parameters);
    case "goal.update":
      return prepareUpdate(context, request.parameters);
  }
};

const journalInput = (
  identity: ReturnType<typeof goalCommandIdentity>,
  sessionId: string,
  prepared: Prepared,
): PersistedCommand => ({
  ...identity,
  aggregateId: sessionId,
  aggregateType: SESSION_GOAL_AGGREGATE,
  eventPayloadJson: JSON.stringify(prepared.eventPayload),
  eventType: "goal.changed",
  expectedRevision: prepared.expectedRevision,
  resultJson: JSON.stringify(prepared.result),
  targetId: sessionId,
  targetType: SESSION_GOAL_AGGREGATE,
});

/**
 * The goal a set or an update left, read back from its row: the receipt holds
 * no text. A goal that changed again since the command no longer matches its
 * receipt, and the reply says so rather than show text the command did not write.
 */
export const goalOfReceipt = (
  context: GoalWriteContext,
  sessionId: string,
  persisted: PersistedCommandResult,
) => {
  const goal = readGoalRecord(context.database, sessionId)?.goal;
  if (goal?.revision !== persisted.aggregateRevision)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Session goal changed after this command; read it with goal show.",
    );
  return goal;
};

const commonOf = (
  request: GoalMutationRequest,
  persisted: PersistedCommandResult,
) => {
  return {
    commandId: request.parameters.commandId,
    delivery: persisted.duplicate ? ("duplicate" as const) : ("new" as const),
    receipt: commandReceiptFromPersisted(
      request.parameters.commandId,
      persisted,
    ),
  };
};

const resultFromCommand = (
  context: GoalWriteContext,
  request: GoalMutationRequest,
  persisted: PersistedCommandResult,
): GoalResult => {
  const common = commonOf(request, persisted);
  if (request.method === "goal.clear")
    return {
      ...common,
      expectedRevision: request.parameters.expectedRevision,
      method: request.method,
      revision: persisted.aggregateRevision,
      sessionId: request.parameters.sessionId,
    };
  const goal = goalOfReceipt(context, request.parameters.sessionId, persisted);
  if (request.method === "goal.set")
    return { ...common, goal, method: request.method };
  return {
    ...common,
    expectedRevision: request.parameters.expectedRevision,
    goal,
    method: request.method,
  };
};

/**
 * A Session never changes its own goal: a person or its parent does
 * (D-334). The principal path refuses it first; the store, or the kernel's
 * authorization of a mark, refuses it again.
 */
export const ownGoalDenied = () =>
  makeNodeRuntimeError(
    SESSION_ROLE_DENIED_ERROR_CODE,
    "A Session never changes its own goal; its parent or a person does.",
  );

const requireNotOwnGoal = (
  context: GoalWriteContext,
  request: GoalMutationRequest,
): void => {
  if (context.actingSessionId === request.parameters.sessionId)
    throw ownGoalDenied();
};

/**
 * Journals one goal change with its receipt and its `goal.changed` event in a
 * single transaction, at the revision the caller expects. It never touches
 * the Session row, its turns or its history. A command id already used
 * returns its first receipt.
 */
export const mutateGoal = (
  context: GoalWriteContext,
  request: GoalLegacyMutationRequest,
): GoalResult => {
  requireNotOwnGoal(context, request);
  const identity = goalCommandIdentity(context.actorId, request);
  const existing = findPersistedCommand(context.database, identity);
  if (existing !== undefined)
    return resultFromCommand(context, request, existing);
  const prepared = prepare(context, request);
  return resultFromCommand(
    context,
    request,
    commitCommandWithMutation({
      database: context.database,
      input: journalInput(identity, request.parameters.sessionId, prepared),
      mutate: () => {
        prepared.apply();
        reconcileBoardOf(context.database, { at: context.now });
      },
      recordedAt: context.now,
    }),
  );
};

/** A command id already used: its first answer, or a conflict when the actor, operation or input differ; `undefined` for a new one. */
export const replayGoalCommand = (
  context: GoalWriteContext,
  request: GoalKernelRequest,
): GoalResult | undefined => {
  const existing = findPersistedCommand(
    context.database,
    goalCommandIdentity(context.actorId, request),
  );
  return existing === undefined
    ? undefined
    : resultFromCommand(context, request, existing);
};

/**
 * A new mark inside the transaction the kernel holds: the checks, the
 * compare-and-set of the line, the board it settles, then its receipt and
 * `goal.changed` event at the goal stream's next revision. The stream must
 * still be at the revision the goal had, as the legacy commit required.
 */
export const markGoal = (
  context: GoalWriteContext,
  request: GoalKernelRequest,
): GoalResult => {
  const { sessionId } = request.parameters;
  const prepared = prepareMark(context, request.parameters);
  const stream = getAggregateRevision(context.database, {
    aggregateId: sessionId,
    aggregateType: SESSION_GOAL_AGGREGATE,
  });
  if (BigInt(stream ?? "0") !== prepared.expectedRevision)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The aggregate revision changed before the command was committed.",
      true,
    );
  prepared.apply();
  reconcileBoardOf(context.database, { at: context.now });
  const { expectedRevision: _expected, ...input } = journalInput(
    goalCommandIdentity(context.actorId, request),
    sessionId,
    prepared,
  );
  return resultFromCommand(
    context,
    request,
    commitCommandInCurrentTransaction(context.database, input, context.now),
  );
};

/** The command ID of the goal a Session create sets, derived from the create's own. */
export const createGoalCommandId = (createCommandId: string): string =>
  `create-goal:${createHash("sha256").update(createCommandId, "utf8").digest("hex").slice(0, 48)}`;

/**
 * Sets the first goal of a Session its create makes, inside the create's own
 * transaction, as `goal.set` would by the creator: the goal's own receipt
 * and `goal.changed` event, under a command ID derived from the create's. A
 * Session whose runtime takes no goal fails, and the create with it.
 */
export const setGoalInCreate = (
  context: GoalWriteContext,
  parameters: Input<"goal.set">,
): void => {
  const request = { method: "goal.set", parameters } as const;
  requireNotOwnGoal(context, request);
  const prepared = prepareSet(context, parameters);
  prepared.apply();
  const { expectedRevision: _expected, ...input } = journalInput(
    goalCommandIdentity(context.actorId, request),
    parameters.sessionId,
    prepared,
  );
  commitCommandInCurrentTransaction(context.database, input, context.now);
};
