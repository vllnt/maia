import {
  PROJECT_LINK_SCHEMA_VERSION,
  type ProjectLinkRecord,
  projectLinkRecordSchema,
  type ProjectLinkTarget,
  sourceControlCheckoutKey,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { decodeJsonObject } from "../canonical-json/index.js";
import type { StoreConnection } from "../storage/transaction/index.js";

/** The store port's reads: a statement reads integers back as `bigint`. */
export type ProjectLinkRows = Pick<StoreConnection, "prepare">;

/** The Workspace and Project a link belongs to; both must match for a row to count. */
export type ProjectLinkScope = {
  readonly containerId: string;
  readonly projectId: string;
};

const linkRowSchema = Schema.Struct({
  actorId: Schema.String,
  containerId: Schema.String,
  createdAt: Schema.String,
  linkId: Schema.String,
  projectId: Schema.String,
  revision: Schema.BigInt,
  state: Schema.String,
  targetJson: Schema.String,
  updatedAt: Schema.String,
});
const decodeLinkRow = Schema.decodeUnknownSync(linkRowSchema);
const countRowSchema = Schema.Struct({ count: Schema.BigInt });
const containerRowSchema = Schema.Struct({ containerId: Schema.String });

const LINK_SELECT = `SELECT link_id AS linkId, container_id AS containerId,
  project_id AS projectId, target_json AS targetJson, actor_id AS actorId,
  state, revision, created_at AS createdAt, updated_at AS updatedAt
  FROM project_links`;

/** Decodes one link row; a malformed row fails closed. */
const linkFromRow = (row: unknown): ProjectLinkRecord => {
  const { revision, targetJson, ...value } = decodeLinkRow(row);
  return projectLinkRecordSchema.parse({
    ...value,
    revision: revision.toString(),
    schemaVersion: PROJECT_LINK_SCHEMA_VERSION,
    target: decodeJsonObject(targetJson),
  });
};

/** One row per target: a repository by its lower-cased `host/owner/name`, a folder by its path. */
export const targetKeyOf = (target: ProjectLinkTarget): string =>
  target.kind === "repo"
    ? sourceControlCheckoutKey(target.host, target.repository)
    : target.path;

/** The link under an ID in the scope, active or removed; none outside it. */
export const readLink = (
  store: ProjectLinkRows,
  scope: ProjectLinkScope,
  linkId: string,
): ProjectLinkRecord | undefined => {
  const row = store
    .prepare(
      `${LINK_SELECT} WHERE link_id = ? AND container_id = ? AND project_id = ?`,
    )
    .get(linkId, scope.containerId, scope.projectId);
  return row === undefined ? undefined : linkFromRow(row);
};

/** The link the scope holds for a target, active or removed. */
export const readLinkForTarget = (
  store: ProjectLinkRows,
  scope: ProjectLinkScope,
  target: ProjectLinkTarget,
): ProjectLinkRecord | undefined => {
  const row = store
    .prepare(
      `${LINK_SELECT} WHERE container_id = ? AND project_id = ? AND kind = ? AND target_key = ?`,
    )
    .get(scope.containerId, scope.projectId, target.kind, targetKeyOf(target));
  return row === undefined ? undefined : linkFromRow(row);
};

/** The scope's active links, oldest first. */
export const listActiveLinks = (
  store: ProjectLinkRows,
  scope: ProjectLinkScope,
): readonly ProjectLinkRecord[] =>
  store
    .prepare(
      `${LINK_SELECT} WHERE container_id = ? AND project_id = ? AND state = 'active'
     ORDER BY created_at, link_id`,
    )
    .all(scope.containerId, scope.projectId)
    .map(linkFromRow);

export const countActiveLinks = (
  store: ProjectLinkRows,
  scope: ProjectLinkScope,
): number =>
  Number(
    Schema.decodeUnknownSync(countRowSchema)(
      store
        .prepare(
          "SELECT COUNT(*) AS count FROM project_links WHERE container_id = ? AND project_id = ? AND state = 'active'",
        )
        .get(scope.containerId, scope.projectId),
    ).count,
  );

/**
 * The Workspace this Node files the Project under, or none when the Project
 * lives on another Node, which this Node cannot check.
 */
export const registeredContainerOf = (
  store: ProjectLinkRows,
  projectId: string,
): string | undefined => {
  const row = store
    .prepare(
      "SELECT container_id AS containerId FROM projects WHERE project_id = ?",
    )
    .get(projectId);
  return row === undefined
    ? undefined
    : Schema.decodeUnknownSync(containerRowSchema)(row).containerId;
};
