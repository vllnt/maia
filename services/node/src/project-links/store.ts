import {
  PROJECT_LINK_AGGREGATE_TYPE,
  type ProjectLinkRecord,
} from "@maiaos/protocol";

import {
  canonicalJson,
  decodeJsonObject,
  hash,
} from "../canonical-json/index.js";
import { commandReceiptFromPersisted } from "../command-receipt/storage/index.js";
import {
  advanceSignedSqliteInteger,
  commitCommandInCurrentTransaction,
  findPersistedCommand,
  type PersistedCommandResult,
} from "../storage/journal/index.js";

import {
  parseProjectLinksRequest,
  parseProjectLinksResult,
  type ProjectLinksRequest,
  type ProjectLinksResult,
} from "./contract.js";
import {
  type ChangeConfirmRequest,
  digestOf,
  inWriteTransaction,
  previewChange,
  projectLinksConflict,
  type ProjectLinksStoreContext,
  type ProjectLinksWriteContext,
  requireApplicable,
  staleProof,
  takePreview,
} from "./preview.js";
import {
  listActiveLinks,
  readLink,
  readLinkForTarget,
  targetKeyOf,
} from "./record.js";

type ConfirmParameters = ChangeConfirmRequest["parameters"];
type Target = Extract<ConfirmParameters["change"], { kind: "link" }>["target"];

/** Exact replay survives proof consumption and expiry, so it binds the request alone. */
const confirmIdentity = (actorId: string, request: ChangeConfirmRequest) => ({
  actorId,
  commandId: request.parameters.commandId,
  method: request.method,
  requestDigest: hash(canonicalJson({ actorId, ...request.parameters })),
});

const requireProof = (
  write: ProjectLinksWriteContext,
  parameters: ConfirmParameters,
): void => {
  const { inputDigest, proof, ...input } = parameters;
  const preview = takePreview(write.database, proof);
  if (
    preview.actorId !== write.actorId ||
    preview.commandId !== input.commandId ||
    preview.containerId !== input.containerId ||
    preview.projectId !== input.projectId ||
    preview.inputDigest !== inputDigest ||
    canonicalJson(preview.change) !== canonicalJson(input.change) ||
    write.now < preview.issuedAt ||
    write.now >= preview.expiresAt ||
    inputDigest !== digestOf(write.actorId, input)
  )
    throw staleProof();
};

const requireForward = (
  write: ProjectLinksWriteContext,
  prior: ProjectLinkRecord | undefined,
): void => {
  if (prior !== undefined && write.now < prior.updatedAt)
    throw projectLinksConflict(
      "The Project link changed before the change was persisted.",
    );
};

const UPSERT_LINK = `INSERT INTO project_links(link_id, container_id, project_id, kind,
    target_key, target_json, actor_id, state, revision, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)
  ON CONFLICT(link_id) DO UPDATE SET target_json = excluded.target_json,
    actor_id = excluded.actor_id, state = 'active',
    revision = excluded.revision, updated_at = excluded.updated_at`;

/** Links a target: revives the row an unlink kept, or adds a row under a new ID. */
const link = (
  write: ProjectLinksWriteContext,
  parameters: ConfirmParameters,
  target: Target,
): string => {
  const prior = readLinkForTarget(write.database, parameters, target);
  requireForward(write, prior);
  const linkId = prior?.linkId ?? write.mintLinkId();
  write.database
    .prepare(UPSERT_LINK)
    .run(
      linkId,
      parameters.containerId,
      parameters.projectId,
      target.kind,
      targetKeyOf(target),
      canonicalJson(target),
      write.actorId,
      advanceSignedSqliteInteger(BigInt(prior?.revision ?? "0")),
      write.now,
      write.now,
    );
  return linkId;
};

/**
 * Applies a checked change. An unlinked row stays as evidence; linking its
 * target again revives that row at the next revision.
 */
const apply = (
  write: ProjectLinksWriteContext,
  parameters: ConfirmParameters,
): string => {
  requireApplicable(write.database, parameters);
  const { change } = parameters;
  if (change.kind === "link") return link(write, parameters, change.target);
  const prior = readLink(write.database, parameters, change.linkId);
  requireForward(write, prior);
  write.database
    .prepare(
      "UPDATE project_links SET state = 'removed', revision = ?, updated_at = ? WHERE link_id = ?",
    )
    .run(
      advanceSignedSqliteInteger(BigInt(prior?.revision ?? "0")),
      write.now,
      change.linkId,
    );
  return change.linkId;
};

const EVENT_TYPE = {
  link: "project-link.linked",
  unlink: "project-link.unlinked",
} as const;

/** An event names the link and its scope, never the path or repository it holds. */
const eventPayloadOf = (value: ProjectLinkRecord): string =>
  JSON.stringify({
    containerId: value.containerId,
    kind: value.target.kind,
    linkId: value.linkId,
    projectId: value.projectId,
    revision: value.revision,
    state: value.state,
  });

/** The receipt, event and replayable result of one applied change. */
const changeCommand = (
  write: ProjectLinksWriteContext,
  request: ChangeConfirmRequest,
  value: ProjectLinkRecord,
) => {
  const { change, commandId, inputDigest } = request.parameters;
  return {
    ...confirmIdentity(write.actorId, request),
    aggregateId: value.linkId,
    aggregateType: PROJECT_LINK_AGGREGATE_TYPE,
    eventPayloadJson: eventPayloadOf(value),
    eventType: EVENT_TYPE[change.kind],
    resultJson: JSON.stringify({
      actorId: write.actorId,
      commandId,
      inputDigest,
      kind: change.kind,
      link: value,
      method: request.method,
    }),
    targetId: value.linkId,
    targetType: PROJECT_LINK_AGGREGATE_TYPE,
  };
};

/** One transaction checks the proof, applies the change and records the receipt and event. */
const commitChange = (
  context: ProjectLinksStoreContext,
  request: ChangeConfirmRequest,
): PersistedCommandResult =>
  inWriteTransaction(context, (write) => {
    requireProof(write, request.parameters);
    const value = readLink(
      write.database,
      request.parameters,
      apply(write, request.parameters),
    );
    if (value === undefined) throw staleProof();
    return commitCommandInCurrentTransaction(
      write.database,
      changeCommand(write, request, value),
      write.now,
    );
  });

const confirm = (
  context: ProjectLinksStoreContext,
  request: ChangeConfirmRequest,
): ProjectLinksResult => {
  const persisted =
    findPersistedCommand(
      context.database,
      confirmIdentity(context.actorId, request),
    ) ?? commitChange(context, request);
  return parseProjectLinksResult({
    ...decodeJsonObject(persisted.resultJson),
    delivery: persisted.duplicate ? "duplicate" : "new",
    receipt: commandReceiptFromPersisted(
      request.parameters.commandId,
      persisted,
    ),
  });
};

/** Lists, previews or confirms on the Node's single writer. */
export const executeProjectLinksStoreRequest = (
  context: ProjectLinksStoreContext,
  raw: ProjectLinksRequest,
): ProjectLinksResult => {
  const request = parseProjectLinksRequest(raw);
  switch (request.method) {
    case "project.links.list":
      return parseProjectLinksResult({
        ...request.parameters,
        items: listActiveLinks(context.database, request.parameters),
        method: "project.links.list",
      });
    case "project.links.change.preview":
      return previewChange(context, request);
    case "project.links.change.confirm":
      return confirm(context, request);
  }
};
