import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  DEFAULT_REPEATING_TRIGGER_FIRES,
  DEFAULT_TRIGGER_EXPIRY_MINUTES,
  MAX_ARMED_TRIGGERS_PER_PROJECT,
  MAX_ARMED_TRIGGERS_PER_SESSION,
  MAX_TIME_TRIGGERS_PER_SESSION,
  MAX_TRIGGER_EXPIRY_MINUTES,
  MAX_TRIGGER_FIRES,
  PULL_REQUEST_TRIGGER_TOPICS,
  TRIGGER_AGGREGATE_TYPE,
  TRIGGER_LIMIT_ERROR_CODE,
  TRIGGER_TARGET_ERROR_CODE,
  type TriggerCancelParameters,
  type TriggerCancelResult,
  type TriggerCreateParameters,
  type TriggerCreateResult,
  type TriggerOrigin,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../../command-receipt/storage/index.js";
import { requireActiveProject } from "../../hold/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import { markSessionActivity } from "../../session/activity/index.js";
import {
  commitCommandWithMutation,
  findPersistedCommand,
  getAggregateRevision,
  type PersistedCommandResult,
} from "../../storage/journal/index.js";

import { requireTrigger } from "./records.js";

const MINUTE = 60_000;

/**
 * Whether a Session may arm a `pull_request` trigger on a link: the code
 * host context owns links and their polls, so the Node composes this check.
 * It throws `trigger_target_refused` or `trigger_limit_reached`.
 */
export type PullRequestTargetCheck = (
  database: DatabaseSync,
  input: {
    readonly linkId: string;
    readonly ownerProjectId: null | string;
    readonly ownerSessionId: string;
  },
) => void;

/** Who changes a trigger: the actor, the origin it creates with, and the time of the write. */
export type TriggerCommandContext = {
  readonly actorId: string;
  readonly database: DatabaseSync;
  readonly now: string;
  readonly origin: TriggerOrigin;
  /** None where the Node reads no pull requests: it then refuses every `pull_request` create. */
  readonly requirePullRequestTarget?: PullRequestTargetCheck;
};

const digestOf = (parts: readonly unknown[]): string =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex");

type CommandIdentity = ReturnType<typeof identityOf>;

const identityOf = (
  actorId: string,
  method: "trigger.cancel" | "trigger.create",
  parameters: TriggerCancelParameters | TriggerCreateParameters,
) => ({
  actorId,
  commandId: parameters.commandId,
  method,
  requestDigest: digestOf([
    "maia.trigger/command/v1",
    actorId,
    method,
    parameters,
  ]),
});

/** A trigger's ID follows from its creator's command, so a retried create names the same trigger. */
const triggerIdOf = (actorId: string, commandId: string): string =>
  `trg_${digestOf(["maia.trigger/id/v1", actorId, commandId]).slice(0, 32)}`;

const sessionRowSchema = Schema.Struct({
  archivedAt: Schema.NullOr(Schema.String),
  projectId: Schema.NullOr(Schema.String),
});
const decodeSessionRow = Schema.decodeUnknownSync(sessionRowSchema);

const readSession = (database: DatabaseSync, sessionId: string) => {
  const row = database
    .prepare(
      `SELECT s.archived_at AS archivedAt, w.project_id AS projectId
      FROM sessions s JOIN workspaces w ON w.workspace_id = s.workspace_id
      WHERE s.session_id = ?`,
    )
    .get(sessionId);
  return row === undefined ? undefined : decodeSessionRow(row);
};

const refuseTarget = (message: string) =>
  makeNodeRuntimeError(TRIGGER_TARGET_ERROR_CODE, message);

/** The Session a trigger wakes: on this Node and not archived. */
const requireOwner = (database: DatabaseSync, sessionId: string) => {
  const owner = readSession(database, sessionId);
  if (owner === undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      `No Session ${sessionId} exists on this Node.`,
    );
  if (owner.archivedAt !== null)
    throw refuseTarget(
      "An archived Session never runs again, so it takes no trigger.",
    );
  return owner;
};

/**
 * A `session` trigger watches another live Session of the owner's own
 * Project on this Node. An unknown Session and another Project's are
 * refused alike, so a refusal reveals no Session outside the Project.
 */
const requireSessionTarget = (
  database: DatabaseSync,
  owner: ReturnType<typeof requireOwner>,
  input: { readonly ownerId: string; readonly targetId: string },
): void => {
  if (input.targetId === input.ownerId)
    throw refuseTarget("A Session cannot wait on its own events.");
  const target = readSession(database, input.targetId);
  if (
    target === undefined ||
    owner.projectId === null ||
    target.projectId !== owner.projectId
  )
    throw refuseTarget(
      "A trigger watches a Session of its own Session's Project.",
    );
  if (target.archivedAt !== null)
    throw refuseTarget("An archived Session reports no more events.");
};

const countArmed = (database: DatabaseSync, where: string, value: string) =>
  Number(
    database
      .prepare(
        `SELECT COUNT(*) AS n FROM triggers
        WHERE state = 'armed' AND origin <> 'default' AND ${where}`,
      )
      .get(value)?.n ?? 0,
  );

const full = (message: string) =>
  makeNodeRuntimeError(TRIGGER_LIMIT_ERROR_CODE, message);

/** Refuses a create once `where` already counts `limit` armed triggers. */
const requireUnder = (
  database: DatabaseSync,
  cap: {
    readonly holder: string;
    readonly limit: number;
    readonly value: string;
    readonly what: string;
    readonly where: string;
  },
): void => {
  if (countArmed(database, cap.where, cap.value) >= cap.limit)
    throw full(
      `${cap.holder} holds at most ${String(cap.limit)} ${cap.what}; cancel one first.`,
    );
};

/** The armed-trigger caps of the Session: all its triggers, and its `time` ones. */
const requireSessionRoom = (
  database: DatabaseSync,
  { sessionId, source }: TriggerCreateParameters,
): void => {
  requireUnder(database, {
    holder: "A Session",
    limit: MAX_ARMED_TRIGGERS_PER_SESSION,
    value: sessionId,
    what: "armed triggers",
    where: "session_id = ?",
  });
  if (source === "time")
    requireUnder(database, {
      holder: "A Session",
      limit: MAX_TIME_TRIGGERS_PER_SESSION,
      value: sessionId,
      what: "armed time triggers",
      where: "source = 'time' AND session_id = ?",
    });
};

/** The armed-trigger cap of the Project; a Session outside a Project has none. */
const requireProjectRoom = (
  database: DatabaseSync,
  projectId: null | string,
): void => {
  if (projectId !== null)
    requireUnder(database, {
      holder: "A Project",
      limit: MAX_ARMED_TRIGGERS_PER_PROJECT,
      value: projectId,
      what: "armed triggers",
      where: "project_id = ?",
    });
};

/**
 * What a create needs before it writes: an owner on this Node, a `session`
 * or `pull_request` target it may watch, and room under every cap. Returns
 * the owner.
 */
const requireCreatable = (
  { database, requirePullRequestTarget }: TriggerCommandContext,
  parameters: TriggerCreateParameters,
) => {
  const owner = requireOwner(database, parameters.sessionId);
  if (owner.projectId !== null) requireActiveProject(database, owner.projectId);
  if (parameters.source === "session")
    requireSessionTarget(database, owner, {
      ownerId: parameters.sessionId,
      targetId: parameters.target.sessionId,
    });
  if (parameters.source === "pull_request") {
    if (requirePullRequestTarget === undefined)
      throw refuseTarget("This Node reads no pull requests.");
    requirePullRequestTarget(database, {
      linkId: parameters.target.linkId,
      ownerProjectId: owner.projectId,
      ownerSessionId: parameters.sessionId,
    });
  }
  requireSessionRoom(database, parameters);
  requireProjectRoom(database, owner.projectId);
  return owner;
};

const iso = (milliseconds: number): string =>
  new Date(milliseconds).toISOString();

/**
 * When a trigger stops waiting and when it first comes due. A one-shot
 * `time` trigger with no expiry of its own stays armed until a minute past
 * its instant when that comes later than the default. An instant past the
 * longest expiry, or past the expiry a create names, fails as invalid.
 */
const timingOf = (
  parameters: TriggerCreateParameters,
  now: number,
): { readonly expiresAt: number; readonly nextDueAt?: number } => {
  const latest = now + MAX_TRIGGER_EXPIRY_MINUTES * MINUTE;
  const named =
    parameters.expiresInMinutes === undefined
      ? undefined
      : now + parameters.expiresInMinutes * MINUTE;
  if (parameters.source === "pull_request" && parameters.until === "merged")
    return { expiresAt: named ?? latest };
  if (parameters.source !== "time")
    return {
      expiresAt: named ?? now + DEFAULT_TRIGGER_EXPIRY_MINUTES * MINUTE,
    };
  if (parameters.everyMinutes !== undefined) {
    const expiresAt = named ?? now + DEFAULT_TRIGGER_EXPIRY_MINUTES * MINUTE;
    return { expiresAt, nextDueAt: now + parameters.everyMinutes * MINUTE };
  }
  const at = Date.parse(parameters.at ?? "");
  const expiresAt =
    named ??
    Math.max(now + DEFAULT_TRIGGER_EXPIRY_MINUTES * MINUTE, at + MINUTE);
  if (at >= expiresAt || expiresAt > latest)
    throw makeNodeRuntimeError(
      "frame_invalid",
      "A time trigger's instant falls after its expiry; name an earlier instant or a later expiry, within seven days.",
    );
  return { expiresAt, nextDueAt: at };
};

const maxFiresOf = (parameters: TriggerCreateParameters): number => {
  if (parameters.source === "time")
    return parameters.everyMinutes === undefined
      ? 1
      : (parameters.maxFires ?? DEFAULT_REPEATING_TRIGGER_FIRES);
  if (parameters.source === "pull_request" && parameters.until === "merged")
    return MAX_TRIGGER_FIRES;
  return parameters.repeat === true
    ? (parameters.maxFires ?? DEFAULT_REPEATING_TRIGGER_FIRES)
    : 1;
};

type TriggerInsert = {
  readonly parameters: TriggerCreateParameters;
  readonly projectId: null | string;
  readonly triggerId: string;
};

/** The target, topics and schedule columns of a new trigger; empty for none. */
const sourceColumnsOf = (parameters: TriggerCreateParameters) => {
  if (parameters.source === "session")
    return [
      parameters.target.sessionId,
      JSON.stringify(parameters.target),
      JSON.stringify(parameters.topics),
      "",
    ];
  if (parameters.source === "pull_request")
    return [
      parameters.target.linkId,
      JSON.stringify(parameters.target),
      JSON.stringify(parameters.topics ?? PULL_REQUEST_TRIGGER_TOPICS),
      "",
    ];
  const schedule =
    parameters.at === undefined
      ? { everyMinutes: parameters.everyMinutes }
      : { at: parameters.at };
  return ["", "", JSON.stringify(["due"]), JSON.stringify(schedule)];
};

const INSERT_TRIGGER_SQL = `INSERT INTO triggers(trigger_id, session_id,
    project_id, source, target_key, target_json, topics_json, schedule_json,
    delivery, origin, created_by, note, max_fires, expires_at, next_due_at,
    state, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, NULLIF(?, ''), ?, NULLIF(?, ''), ?, ?, ?,
    NULLIF(?, ''), ?, ?, NULLIF(?, ''), 'armed', ?, ?)`;

const insertTrigger = (
  context: TriggerCommandContext,
  input: TriggerInsert,
): void => {
  const { actorId, database, now, origin } = context;
  const { parameters, projectId, triggerId } = input;
  const timing = timingOf(parameters, Date.parse(now));
  database
    .prepare(INSERT_TRIGGER_SQL)
    .run(
      triggerId,
      parameters.sessionId,
      projectId,
      parameters.source,
      ...sourceColumnsOf(parameters),
      parameters.delivery ?? "queue",
      origin,
      actorId,
      parameters.note ?? "",
      maxFiresOf(parameters),
      iso(timing.expiresAt),
      timing.nextDueAt === undefined ? "" : iso(timing.nextDueAt),
      now,
      now,
    );
  markSessionActivity(database, parameters.sessionId, now);
};

const expectedRevisionOf = (database: DatabaseSync, sessionId: string) =>
  BigInt(
    getAggregateRevision(database, {
      aggregateId: sessionId,
      aggregateType: TRIGGER_AGGREGATE_TYPE,
    }) ?? "0",
  );

/** The stream, event and target fields of a trigger command on one Session's stream. */
const triggerCommandFields = (
  database: DatabaseSync,
  input: {
    readonly eventType: "trigger.cancelled" | "trigger.created";
    readonly sessionId: string;
    readonly state: "armed" | "cancelled";
    readonly triggerIds: readonly string[];
  },
) => ({
  aggregateId: input.sessionId,
  aggregateType: TRIGGER_AGGREGATE_TYPE,
  eventPayloadJson: JSON.stringify({
    sessionId: input.sessionId,
    state: input.state,
    triggerIds: input.triggerIds,
  }),
  eventType: input.eventType,
  expectedRevision: expectedRevisionOf(database, input.sessionId),
  targetId: input.sessionId,
  targetType: TRIGGER_AGGREGATE_TYPE,
});

const receiptFields = (
  commandId: string,
  persisted: PersistedCommandResult,
) => ({
  commandId,
  delivery: persisted.duplicate ? ("duplicate" as const) : ("new" as const),
  receipt: commandReceiptFromPersisted(commandId, persisted),
});

const createdIdSchema = Schema.Struct({ triggerId: Schema.String });
const decodeCreatedId = Schema.decodeUnknownSync(
  Schema.fromJsonString(createdIdSchema),
);

const createResult = (
  context: TriggerCommandContext,
  parameters: TriggerCreateParameters,
  persisted: PersistedCommandResult,
): TriggerCreateResult => ({
  ...receiptFields(parameters.commandId, persisted),
  method: "trigger.create",
  trigger: requireTrigger(
    context.database,
    decodeCreatedId(persisted.resultJson).triggerId,
  ),
});

/** Writes a new trigger with its receipt and `trigger.created` event, in one transaction. */
const commitCreate = (
  context: TriggerCommandContext,
  input: TriggerInsert & { readonly identity: CommandIdentity },
): PersistedCommandResult => {
  const { database, now } = context;
  const { identity, parameters, projectId, triggerId } = input;
  return commitCommandWithMutation({
    database,
    input: {
      ...identity,
      ...triggerCommandFields(database, {
        eventType: "trigger.created",
        sessionId: parameters.sessionId,
        state: "armed",
        triggerIds: [triggerId],
      }),
      resultJson: JSON.stringify({ triggerId }),
    },
    mutate: () => {
      insertTrigger(context, { parameters, projectId, triggerId });
    },
    recordedAt: now,
  });
};

/**
 * Arms one trigger for a Session with its receipt and `trigger.created`
 * event, in one transaction. The Session has to live on this Node; a
 * `session` target has to be another live Session of its Project; the
 * Session's and Project's caps hold. A command ID already used returns its
 * first receipt and the trigger as it stands now.
 */
export const createTrigger = (
  context: TriggerCommandContext,
  parameters: TriggerCreateParameters,
): TriggerCreateResult => {
  const { actorId, database } = context;
  const identity = identityOf(actorId, "trigger.create", parameters);
  const existing = findPersistedCommand(database, identity);
  if (existing !== undefined)
    return createResult(context, parameters, existing);
  const { projectId } = requireCreatable(context, parameters);
  const persisted = commitCreate(context, {
    identity,
    parameters,
    projectId,
    triggerId: triggerIdOf(actorId, parameters.commandId),
  });
  return createResult(context, parameters, persisted);
};

const cancelResult = (
  database: DatabaseSync,
  parameters: TriggerCancelParameters,
  persisted: PersistedCommandResult,
): TriggerCancelResult => ({
  ...receiptFields(parameters.commandId, persisted),
  method: "trigger.cancel",
  triggers: parameters.triggerIds.map((triggerId) =>
    requireTrigger(database, triggerId),
  ),
});

/** The first result of a cancel this actor already ran under its command ID; none for a new one. */
export const replayCancel = (
  database: DatabaseSync,
  actorId: string,
  parameters: TriggerCancelParameters,
): TriggerCancelResult | undefined => {
  const existing = findPersistedCommand(
    database,
    identityOf(actorId, "trigger.cancel", parameters),
  );
  return existing === undefined
    ? undefined
    : cancelResult(database, parameters, existing);
};

/** The one Session every named trigger wakes. */
const ownerOf = (
  database: DatabaseSync,
  triggerIds: readonly string[],
): string => {
  const sessions = new Set(
    triggerIds.map(
      (triggerId) => requireTrigger(database, triggerId).sessionId,
    ),
  );
  const [sessionId] = sessions;
  if (sessionId === undefined || sessions.size !== 1)
    throw refuseTarget("One cancel names the triggers of one Session.");
  return sessionId;
};

/** What a cancel records on a fire it stops before its wake reaches the Session. */
export const TRIGGER_CANCELLED_CODE = "trigger_cancelled";

/**
 * Cancels the named triggers that are still armed, refuses every fire of
 * theirs that waits for a wake no claim holds, so a cancelled trigger wakes
 * the Session no more, and settles their Session's status. A fire the
 * sender already claimed goes out with its batch: the claim came first. A
 * trigger that already ended keeps its state and its waiting wake.
 */
const cancelArmed = (
  database: DatabaseSync,
  input: {
    readonly now: string;
    readonly sessionId: string;
    readonly triggerIds: readonly string[];
  },
): void => {
  const cancel = database.prepare(
    `UPDATE triggers SET state = 'cancelled', next_due_at = NULL,
      updated_at = ?
    WHERE trigger_id = ? AND state = 'armed' AND origin <> 'default'`,
  );
  const refuse = database.prepare(
    `UPDATE trigger_fires SET outcome = 'refused', refusal_code = ?,
      updated_at = ?
    WHERE trigger_id = ? AND outcome = 'pending' AND batch_key IS NULL`,
  );
  input.triggerIds.forEach((triggerId) => {
    if (cancel.run(input.now, triggerId).changes > 0)
      refuse.run(TRIGGER_CANCELLED_CODE, input.now, triggerId);
  });
  markSessionActivity(database, input.sessionId, input.now);
};

/**
 * Cancels the named triggers of one Session with a receipt and a
 * `trigger.cancelled` event, in one transaction. A trigger that already
 * fired, expired, ended by cancel or failed keeps its state, so a cancel that races a fire
 * still succeeds and shows the fire. A command ID already used returns its
 * first receipt and the triggers as they stand now.
 */
export const cancelTriggers = (
  context: TriggerCommandContext,
  parameters: TriggerCancelParameters,
): TriggerCancelResult => {
  const { actorId, database, now } = context;
  const identity = identityOf(actorId, "trigger.cancel", parameters);
  const existing = findPersistedCommand(database, identity);
  if (existing !== undefined)
    return cancelResult(database, parameters, existing);
  const { triggerIds } = parameters;
  const sessionId = ownerOf(database, triggerIds);
  const persisted = commitCommandWithMutation({
    database,
    input: {
      ...identity,
      ...triggerCommandFields(database, {
        eventType: "trigger.cancelled",
        sessionId,
        state: "cancelled",
        triggerIds,
      }),
      resultJson: JSON.stringify({ triggerIds }),
    },
    mutate: () => {
      cancelArmed(database, { now, sessionId, triggerIds });
    },
    recordedAt: now,
  });
  return cancelResult(database, parameters, persisted);
};
