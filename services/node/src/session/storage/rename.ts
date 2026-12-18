import type { DatabaseSync } from "node:sqlite";

import {
  sessionEffortLevels,
  type SessionPinParameters,
  type SessionPinResult,
  sessionPinResultSchema,
  type SessionRenameParameters,
  type SessionRenameResult,
  sessionRenameResultSchema,
  sessionSettingsChangeInPlace,
  type SessionSettingsSetParameters,
  type SessionSettingsSetResult,
  sessionSettingsSetResultSchema,
  type SessionSwitchConfirmResult,
  sessionSwitchConfirmResultSchema,
  type SessionToolsSetConfirmParameters,
  type SessionToolsSetConfirmResult,
  sessionToolsSetConfirmResultSchema,
  type SessionToolsSetPreviewParameters,
  type SessionToolsSetPreviewResult,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { canonicalJson, hash } from "../../canonical-json/index.js";
import { commandReceiptFromPersisted } from "../../command-receipt/storage/index.js";
import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  advanceSignedSqliteInteger,
  commitCommandInCurrentTransaction,
  findPersistedCommand,
  type PersistedCommandResult,
} from "../../storage/journal/index.js";
import {
  PREVIEW_TTL_MS,
  previewProofBinding,
  type PreviewProofs,
} from "../preview-proof/index.js";

import {
  projectPersistedSession,
  projectStoredSession,
  type StoredSession,
} from "./projection/index.js";
import {
  inTransaction,
  readSession,
  SESSION_AGGREGATE_TYPE,
  sessionRuntimeProfile,
} from "./record/index.js";
import {
  applyToolChange,
  toolChangeServers,
  writeToolChange,
} from "./tool-selection/index.js";

type EditInput<TParameters> = {
  readonly actorId: string;
  readonly parameters: TParameters;
  readonly requestDigest: string;
};

export type SessionRenameInput = EditInput<SessionRenameParameters>;
export type SessionPinInput = EditInput<SessionPinParameters>;
export type SessionSettingsSetInput = EditInput<SessionSettingsSetParameters>;

/**
 * One edit a person makes to a Session's row (its title, its pin, the model
 * and effort of its next turn): the columns it sets, the values it binds, and
 * how the journal names it.
 */
type Edit<TResult> = {
  /**
   * What its receipt keeps beside the Session, which it then keeps under
   * `session`, as every in-place switch does; absent, the receipt is the
   * bare Session.
   */
  readonly besideSession?: (
    database: DatabaseSync,
    next: StoredSession,
  ) => Readonly<Record<string, unknown>>;
  /** The Session after the edit, before its revision and time move. */
  readonly change: (current: StoredSession) => StoredSession;
  readonly column:
    | "executor_model = NULLIF(?, ''), executor_effort = NULLIF(?, ''), executor_effort_default = ?"
    | "pinned_at = NULLIF(?, '')"
    | "title = ?"
    | "tool_selection_revision = ?";
  readonly event: {
    readonly data: Readonly<Record<string, unknown>>;
    readonly type:
      | "session.pinned"
      | "session.renamed"
      | "session.settings.changed"
      | "session.tools.changed";
  };
  readonly method:
    | "session.pin"
    | "session.rename"
    | "session.settings.set"
    | "session.switch.confirm"
    | "session.tools.set.confirm";
  /** The edit's name in an error: "rename" or "pin". */
  readonly noun: string;
  readonly parse: (value: unknown) => TResult;
  /** A refusal of the edit on the Session as it stands, inside the edit's transaction. */
  readonly refuse?: (database: DatabaseSync, current: StoredSession) => void;
  readonly values: (next: StoredSession) => readonly (number | string)[];
  readonly writeRelated?: (database: DatabaseSync, next: StoredSession) => void;
};

type Target = {
  readonly commandId: string;
  readonly expectedRevision: string;
  readonly sessionId: string;
};

/** One edit's run: the database, the edit, the caller's input and the time. */
type Step<TResult> = {
  readonly database: DatabaseSync;
  readonly edit: Edit<TResult>;
  readonly input: EditInput<Target>;
  readonly recordedAt: string;
};

const decodeJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Unknown),
);
const decodeFields = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);

const conflict = (message: string) =>
  makeNodeRuntimeError("storage_conflict", message, true);

/** The Session an edit's receipt keeps and the fields beside it. */
const storedResult = (
  { besideSession }: Pick<Edit<unknown>, "besideSession">,
  resultJson: string,
): {
  readonly fields: Readonly<Record<string, unknown>>;
  readonly session: unknown;
} => {
  if (besideSession === undefined)
    return { fields: {}, session: decodeJson(resultJson) };
  const { session, ...fields } = decodeFields(resultJson);
  return { fields, session };
};

/** Decodes a stored or replayed edit with its receipt. */
const resultFromCommand = <TResult>(
  edit: Edit<TResult>,
  commandId: string,
  result: PersistedCommandResult,
): TResult => {
  try {
    const { fields, session } = storedResult(edit, result.resultJson);
    return edit.parse({
      ...fields,
      delivery: result.duplicate ? "duplicate" : "new",
      method: edit.method,
      receipt: commandReceiptFromPersisted(commandId, result),
      session: projectPersistedSession(session),
    });
  } catch (error) {
    if (error instanceof NodeRuntimeError) throw error;
    throw makeNodeRuntimeError(
      "storage_corrupt",
      `The persisted session ${edit.noun} result is invalid.`,
    );
  }
};

/** The same Session one revision later with the edit; its state and failure stay. */
const editedSession = <TResult>({
  database,
  edit,
  input: { parameters: target },
  recordedAt,
}: Step<TResult>): StoredSession => {
  const current = readSession(database, target.sessionId);
  if (current.revision !== target.expectedRevision)
    throw conflict(
      `The session revision changed before the ${edit.noun}: it is now ${current.revision}; retry at that revision with the same command id.`,
    );
  edit.refuse?.(database, current);
  return {
    ...edit.change(current),
    revision: advanceSignedSqliteInteger(current.revision).toString(),
    updatedAt: recordedAt,
  };
};

/** Compare-and-set on the Session row; a missed row never gets a receipt. */
const updateRow = <TResult>(
  { database, edit, input: { parameters: target } }: Step<TResult>,
  next: StoredSession,
): void => {
  const { changes } = database
    .prepare(
      `UPDATE sessions SET ${edit.column}, revision = ?, updated_at = ?
       WHERE session_id = ? AND revision = ?`,
    )
    .run(
      ...edit.values(next),
      BigInt(next.revision),
      next.updatedAt,
      next.id,
      BigInt(target.expectedRevision),
    );
  if (changes !== 1 && changes !== 1n)
    throw conflict(`The session changed before the ${edit.noun}.`);
};

/** The receipt's result: the bare Session, or the Session with the fields beside it. */
const receiptJson = <TResult>(
  { besideSession }: Edit<TResult>,
  database: DatabaseSync,
  next: StoredSession,
): string =>
  JSON.stringify(
    besideSession === undefined
      ? projectStoredSession(next)
      : {
          ...besideSession(database, next),
          session: projectStoredSession(next),
        },
  );

const commitEdit = <TResult>(step: Step<TResult>): PersistedCommandResult => {
  const { database, edit, input, recordedAt } = step;
  const next = editedSession(step);
  updateRow(step, next);
  edit.writeRelated?.(database, next);
  return commitCommandInCurrentTransaction(
    database,
    {
      actorId: input.actorId,
      aggregateId: next.id,
      aggregateType: SESSION_AGGREGATE_TYPE,
      commandId: input.parameters.commandId,
      eventPayloadJson: JSON.stringify({
        ...sessionRuntimeProfile(next),
        ...edit.event.data,
      }),
      eventType: edit.event.type,
      method: edit.method,
      requestDigest: input.requestDigest,
      resultJson: receiptJson(edit, database, next),
      targetId: next.id,
      targetType: SESSION_AGGREGATE_TYPE,
    },
    recordedAt,
  );
};

/** Runs an edit at the revision the caller read, or replays it under the same command ID. */
const editSession = <TResult>(step: Step<TResult>): TResult => {
  const { database, edit, input } = step;
  return resultFromCommand(
    edit,
    input.parameters.commandId,
    inTransaction(
      database,
      () =>
        findPersistedCommand(database, {
          actorId: input.actorId,
          commandId: input.parameters.commandId,
          method: edit.method,
          requestDigest: input.requestDigest,
        }) ?? commitEdit(step),
    ),
  );
};

/**
 * Renames a Session at the revision the caller read, with a receipt and a
 * `session.renamed` event; a retry under the same command ID replays it.
 */
export const renameSession = (
  database: DatabaseSync,
  input: SessionRenameInput,
  recordedAt: string,
): SessionRenameResult => {
  const { title } = input.parameters;
  return editSession({
    database,
    edit: {
      change: (current) => ({ ...current, title }),
      column: "title = ?",
      event: { data: { title }, type: "session.renamed" },
      method: "session.rename",
      noun: "rename",
      parse: (value) => sessionRenameResultSchema.parse(value),
      values: () => [title],
    },
    input,
    recordedAt,
  });
};

/**
 * Pins or unpins a Session at the revision the caller read, with a receipt
 * and a `session.pinned` event; a retry under the same command ID replays it.
 * A Session pinned again keeps the time of its first pin, so a repeated pin
 * never reorders it.
 */
export const pinSession = (
  database: DatabaseSync,
  input: SessionPinInput,
  recordedAt: string,
): SessionPinResult => {
  const { pinned } = input.parameters;
  return editSession({
    database,
    edit: {
      change: ({ pinnedAt, ...rest }) =>
        pinned ? { ...rest, pinnedAt: pinnedAt ?? recordedAt } : rest,
      column: "pinned_at = NULLIF(?, '')",
      event: { data: { pinned }, type: "session.pinned" },
      method: "session.pin",
      noun: "pin",
      parse: (value) => sessionPinResultSchema.parse(value),
      // An empty text stores NULL: the row holds no pin.
      values: (next) => [next.pinnedAt ?? ""],
    },
    input,
    recordedAt,
  });
};

/**
 * The Session's executor with the model and effort the request names, or a
 * refusal: a Session with no executor, or one whose executor takes neither on
 * a running Session, changes them by a switch to a new Session.
 */
const changedExecutor = (
  { executor, id }: StoredSession,
  { effort, model }: SessionSettingsSetParameters,
): NonNullable<StoredSession["executor"]> => {
  if (executor === undefined || !sessionSettingsChangeInPlace(executor.kind))
    throw makeNodeRuntimeError(
      "command_not_implemented",
      `Session ${id} ${executor === undefined ? "has no vendor executor" : `runs ${executor.kind}`}, which takes no new model or effort while it runs: switch to a new Session with 'maia session switch'.`,
    );
  const levels = sessionEffortLevels(executor.kind);
  if (typeof effort === "string" && !levels.includes(effort))
    throw makeNodeRuntimeError(
      "configuration_invalid",
      `Effort '${effort}' is not supported by ${executor.kind}: use ${levels.join(", ")}.`,
    );
  const { effort: previous, ...rest } = executor;
  return {
    ...rest,
    ...(effort === undefined && previous !== undefined
      ? { effort: previous }
      : {}),
    ...(typeof effort === "string" ? { effort } : {}),
    ...(model === undefined ? {} : { model }),
  };
};

const applySettings = (
  current: StoredSession,
  parameters: SessionSettingsSetParameters,
): StoredSession => {
  const { useDefaultEffort, ...session } = current;
  return {
    ...session,
    executor: changedExecutor(current, parameters),
    ...(parameters.effort === null ||
    (parameters.effort === undefined && useDefaultEffort === true)
      ? { useDefaultEffort: true }
      : {}),
  };
};

/** The settings edit: both columns take the Session's effective values. */
const settingsEdit = (
  parameters: SessionSettingsSetParameters,
): Edit<SessionSettingsSetResult> => ({
  change: (current) => applySettings(current, parameters),
  column:
    "executor_model = NULLIF(?, ''), executor_effort = NULLIF(?, ''), executor_effort_default = ?",
  event: {
    data: {
      ...(parameters.effort === undefined ? {} : { effort: parameters.effort }),
      ...(parameters.model === undefined ? {} : { model: parameters.model }),
    },
    type: "session.settings.changed",
  },
  method: "session.settings.set",
  noun: "settings change",
  parse: (value) => sessionSettingsSetResultSchema.parse(value),
  values: ({ executor, useDefaultEffort }) => [
    executor?.model ?? "",
    executor?.effort ?? "",
    useDefaultEffort === true ? 1 : 0,
  ],
});

/**
 * Sets the model, the effort or both that a running Claude Code or Codex
 * Session's next turn takes, at the revision the caller read, with a receipt
 * and a `session.settings.changed` event; a retry under the same command ID
 * replays it. The executor binding keeps the Session's launch values.
 */
export const setSessionSettings = (
  database: DatabaseSync,
  input: SessionSettingsSetInput,
  recordedAt: string,
): SessionSettingsSetResult =>
  editSession({
    database,
    edit: settingsEdit(input.parameters),
    input,
    recordedAt,
  });

/**
 * Refuses a live Session whose stop another switch has fenced and not yet
 * settled: the fence stops the activation and leaves the Session live, and
 * its owner then commits a new activation or stops the Session, so an edit
 * now would report a running Session that the owner stops. No other write
 * leaves a live Session with a stopped activation; the stop revision cannot
 * say a fence is open, as nothing lowers it.
 */
const refuseFencedStop = (
  database: DatabaseSync,
  current: StoredSession,
): void => {
  const fenced = database
    .prepare(
      `SELECT 1 FROM sessions
         JOIN session_runtime_activations AS activation
           ON activation.session_id = sessions.session_id
         WHERE sessions.session_id = ?
           AND sessions.state IN ('running', 'starting', 'recovering')
           AND activation.status = 'stopped'`,
    )
    .get(current.id);
  if (fenced !== undefined)
    throw conflict(
      "The Session is stopping for another switch; retry once it settles.",
    );
};

/** The Goal a switch carries, as every in-place switch's receipt names it. */
const goalCarried = (
  database: DatabaseSync,
  { id }: StoredSession,
): Readonly<Record<string, unknown>> =>
  database
    .prepare(
      "SELECT 1 FROM session_goals WHERE session_id = ? AND text IS NOT NULL",
    )
    .get(id) === undefined
    ? {}
    : { goalCarried: true };

/** A model switch's result in the shape of every in-place switch's. */
const modelSwitchResult = (
  value: unknown,
  sessionId: string,
): SessionSwitchConfirmResult => {
  const field = (name: string): unknown => Reflect.get(new Object(value), name);
  return sessionSwitchConfirmResultSchema.parse({
    delivery: field("delivery"),
    ...(field("goalCarried") === true ? { goalCarried: true } : {}),
    method: "session.switch.confirm",
    mode: "in-place",
    path: "context-handoff",
    receipt: field("receipt"),
    session: field("session"),
    sourceSessionId: sessionId,
  });
};

/**
 * An in-place switch of the model alone, on the same account, that a
 * person confirmed: the
 * settings edit of the Session's next turn, with no restart, under the
 * switch's receipt; a retry under the same command ID replays it. The
 * caller checks the switch's preview first.
 */
export const switchSessionModel = (
  database: DatabaseSync,
  input: SessionSettingsSetInput,
  recordedAt: string,
): SessionSwitchConfirmResult =>
  editSession({
    database,
    edit: {
      ...settingsEdit(input.parameters),
      besideSession: goalCarried,
      method: "session.switch.confirm",
      noun: "model switch",
      parse: (value) => modelSwitchResult(value, input.parameters.sessionId),
      refuse: refuseFencedStop,
    },
    input,
    recordedAt,
  });

type ToolSetTarget = SessionToolsSetPreviewParameters & {
  readonly expectedRevision: string;
};

const toolSetDigest = (
  actorId: string,
  { change, commandId, expectedRevision, sessionId }: ToolSetTarget,
) =>
  hash(
    canonicalJson({
      actorId,
      change,
      commandId,
      expectedRevision,
      method: "session.tools.set.confirm",
      sessionId,
    }),
  );

type ToolSetInput<TParameters> = {
  readonly actorId: string;
  readonly parameters: TParameters;
  readonly proofs: PreviewProofs;
};

const savedToolsOf = ({ mcpServers, tools }: StoredSession) => ({
  ...(mcpServers === undefined ? {} : { mcpServers }),
  ...(tools === undefined ? {} : { tools }),
});

export const previewSessionTools = (
  database: DatabaseSync,
  {
    actorId,
    parameters,
    proofs,
  }: ToolSetInput<SessionToolsSetPreviewParameters>,
  recordedAt: string,
): SessionToolsSetPreviewResult => {
  const session = readSession(database, parameters.sessionId);
  const bound = { ...parameters, expectedRevision: session.revision };
  const inputDigest = toolSetDigest(actorId, bound);
  const servers = toolChangeServers(database, session, parameters.change);
  const validUntil = new Date(
    Date.parse(recordedAt) + PREVIEW_TTL_MS,
  ).toISOString();
  return {
    ...bound,
    current: savedToolsOf(session),
    inputDigest,
    method: "session.tools.set.preview",
    proof: proofs.seal(
      previewProofBinding(inputDigest, validUntil, canonicalJson(servers)),
    ),
    validUntil,
  };
};

const confirmedToolEdit =
  (
    database: DatabaseSync,
    {
      actorId,
      parameters,
      proofs,
    }: ToolSetInput<SessionToolsSetConfirmParameters>,
    recordedAt: string,
  ) =>
  (current: StoredSession): StoredSession => {
    const { change, inputDigest, proof, validUntil } = parameters;
    const digest = toolSetDigest(actorId, parameters);
    const servers = toolChangeServers(database, current, change);
    if (
      digest !== inputDigest ||
      recordedAt >= validUntil ||
      !proofs.matches(
        previewProofBinding(digest, validUntil, canonicalJson(servers)),
        proof,
      )
    )
      throw conflict(
        "The tool set confirmation no longer matches its preview. Preview the change again.",
      );
    const { mcpServers: _servers, tools: _tools, ...session } = current;
    return { ...session, ...applyToolChange(savedToolsOf(current), change) };
  };

export const confirmSessionTools = (
  database: DatabaseSync,
  input: ToolSetInput<SessionToolsSetConfirmParameters>,
  recordedAt: string,
): SessionToolsSetConfirmResult => {
  const { actorId, parameters } = input;
  return editSession({
    database,
    edit: {
      change: confirmedToolEdit(database, input, recordedAt),
      column: "tool_selection_revision = ?",
      event: { data: parameters.change, type: "session.tools.changed" },
      method: "session.tools.set.confirm",
      noun: "tool set change",
      parse: sessionToolsSetConfirmResultSchema.parse,
      values: ({ revision }) => [revision],
      writeRelated: writeToolChange,
    },
    input: {
      actorId,
      parameters,
      requestDigest: hash(canonicalJson(parameters)),
    },
    recordedAt,
  });
};
