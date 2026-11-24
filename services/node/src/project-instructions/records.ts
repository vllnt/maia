import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import type { ProjectInstructions } from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";

const rowSchema = Schema.Struct({
  digest: Schema.String,
  projectId: Schema.String,
  revision: Schema.Number,
  text: Schema.String,
  updatedAt: Schema.String,
});
const decodeRow = Schema.decodeUnknownSync(rowSchema, {
  onExcessProperty: "error",
});

const recordOf = (row: unknown): ProjectInstructions => {
  const decoded = decodeRow(row);
  return { ...decoded, revision: String(decoded.revision) };
};

/** A Project's current instructions, or none when none were ever written. A cleared document keeps its row and revision. */
export const readProjectInstructions = (
  database: DatabaseSync,
  projectId: string,
): ProjectInstructions | undefined => {
  const stored = database
    .prepare(
      `SELECT project_id AS projectId, revision, text, digest,
         updated_at AS updatedAt
       FROM project_instructions WHERE project_id = ?`,
    )
    .get(projectId);
  return stored === undefined ? undefined : recordOf(stored);
};

/** The instructions of the Project a Session belongs to; a Session reads them at the start of each turn. */
export const readSessionProjectInstructions = (
  database: DatabaseSync,
  sessionId: string,
): ProjectInstructions | undefined => {
  const stored = database
    .prepare(
      `SELECT instructions.project_id AS projectId, instructions.revision AS revision,
         instructions.text AS text, instructions.digest AS digest,
         instructions.updated_at AS updatedAt
       FROM sessions
       JOIN workspaces ON workspaces.workspace_id = sessions.workspace_id
       JOIN project_instructions AS instructions
         ON instructions.project_id = workspaces.project_id
       WHERE sessions.session_id = ?`,
    )
    .get(sessionId);
  return stored === undefined ? undefined : recordOf(stored);
};

export const requireProject = (
  database: DatabaseSync,
  projectId: string,
): void => {
  const found = database
    .prepare("SELECT 1 AS found FROM projects WHERE project_id = ?")
    .get(projectId);
  if (found === undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The Project was not found.",
    );
};

export const instructionsDigest = (text: string): string =>
  `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;
