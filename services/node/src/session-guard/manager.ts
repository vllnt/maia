import type { DatabaseSync } from "node:sqlite";

import { MANAGER_EXISTS_ERROR_CODE } from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";

import type { SessionLineage } from "./admission.js";

/** The label whose value names the owner of a manager slot. */
export const MANAGER_OWNER_LABEL = "owner";

const existingManagerRowSchema = Schema.Struct({ sessionId: Schema.String });

/** A manager is a top-level orchestrator; an orchestrator child is not one. */
export const isManagerLineage = (lineage: SessionLineage): boolean =>
  lineage.role === "orchestrator" && lineage.parentSessionId === undefined;

const existingManager = (
  database: DatabaseSync,
  projectId: string,
  owner: string,
): string | undefined => {
  const row = database
    .prepare(
      `SELECT sessions.session_id AS sessionId FROM sessions
       JOIN session_lineage AS lineage
         ON lineage.session_id = sessions.session_id
       JOIN workspaces ON workspaces.workspace_id = sessions.workspace_id
       WHERE lineage.role = 'orchestrator'
         AND lineage.parent_session_id IS NULL
         AND workspaces.project_id = ?
         AND sessions.archived_at IS NULL
         AND json_extract(sessions.labels_json, '$.owner') = ?
       ORDER BY sessions.created_at LIMIT 1`,
    )
    .get(projectId, owner);
  return row === undefined
    ? undefined
    : Schema.decodeUnknownSync(existingManagerRowSchema)(row).sessionId;
};

/**
 * A Project has one manager per `owner` label value until that manager is
 * archived ([D-201](https://maia-os.vllnt.com/en/docs/decisions#d-201)). The check runs in
 * the write transaction that inserts the Session, after a replayed command
 * found its receipt, so concurrent creates never pass together. A Session
 * without an owner label never held a slot.
 */
export const requireManagerSlot = (
  database: DatabaseSync,
  input: {
    readonly labels?: Readonly<Record<string, string>>;
    readonly lineage: SessionLineage;
    readonly projectId: string;
  },
): void => {
  if (!isManagerLineage(input.lineage)) return;
  const owner = input.labels?.[MANAGER_OWNER_LABEL];
  if (owner === undefined)
    throw makeNodeRuntimeError(
      "configuration_invalid",
      `A top-level orchestrator Session needs an ${MANAGER_OWNER_LABEL} label.`,
    );
  const sessionId = existingManager(database, input.projectId, owner);
  if (sessionId !== undefined)
    throw makeNodeRuntimeError(
      MANAGER_EXISTS_ERROR_CODE,
      `The Project already has the manager Session ${sessionId} for owner ${owner}; reattach to it, resume it, or archive it first.`,
    );
};

const projectRowSchema = Schema.Struct({ projectId: Schema.String });

/**
 * Reads whether a top-level orchestrator create would find its slot taken.
 * The create transaction decides; this read spares the checkout a refused
 * manager would provision first.
 */
export const checkManagerAdmission = (
  database: DatabaseSync,
  input: {
    readonly labels?: Readonly<Record<string, string>>;
    readonly role: SessionLineage["role"];
    readonly workspaceId: string;
  },
): void => {
  const row = database
    .prepare(
      "SELECT project_id AS projectId FROM workspaces WHERE workspace_id = ?",
    )
    .get(input.workspaceId);
  if (row === undefined) return;
  requireManagerSlot(database, {
    ...(input.labels === undefined ? {} : { labels: input.labels }),
    lineage: { depth: 0, role: input.role },
    projectId: Schema.decodeUnknownSync(projectRowSchema)(row).projectId,
  });
};
