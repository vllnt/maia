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
  type SessionToolsSetConfirmParameters,
  type SessionToolsSetConfirmResult,
  sessionToolsSetConfirmResultSchema,
  type SessionToolsSetPreviewParameters,
  type SessionToolsSetPreviewResult,
} from "@maiaos/protocol";

import { canonicalJson, hash } from "../../../canonical-json/index.js";
import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import {
  PREVIEW_TTL_MS,
  previewProofBinding,
  type PreviewProofs,
} from "../../preview-proof/index.js";
import type { StoredSession } from "../projection/index.js";
import { readSession } from "../record/index.js";
import {
  applyToolChange,
  savedToolsOf,
  toolChangeServers,
  writeToolChange,
} from "../tool-selection/index.js";

import { conflict, type Edit, type EditInput, editSession } from "./edit.js";

export type SessionRenameInput = EditInput<SessionRenameParameters>;
export type SessionPinInput = EditInput<SessionPinParameters>;
export type SessionSettingsSetInput = EditInput<SessionSettingsSetParameters>;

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
