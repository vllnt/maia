import type { DatabaseSync } from "node:sqlite";

import { PROJECT_KNOWLEDGE_CONTEXT_BYTES } from "@maiaos/protocol";
import { Schema } from "effect";

import {
  type KnowledgeRequestOf,
  type KnowledgeResultOf,
  knowledgeRevision,
  listStoredFiles,
  type ProjectKnowledgeStoreContext,
  requireProject,
  totalsOf,
} from "../stored/index.js";

const contentRowSchema = Schema.Struct({
  content: Schema.String,
  path: Schema.String,
});
const decodeContent = Schema.decodeUnknownSync(contentRowSchema, {
  onExcessProperty: "error",
});

/** A Project's whole set: its files' text in path order, at the revision of the read. */
export type ProjectKnowledgeSet = {
  readonly files: readonly {
    readonly content: string;
    readonly path: string;
  }[];
  readonly projectId: string;
  readonly revision: string;
};

/** The Project's files with their sizes and digests; the text stays on the Node. */
export const listKnowledge = (
  context: ProjectKnowledgeStoreContext,
  request: KnowledgeRequestOf<"project.knowledge.list">,
): KnowledgeResultOf<"project.knowledge.list"> => {
  const { projectId } = request.parameters;
  requireProject(context.database, projectId);
  const files = listStoredFiles(context.database, projectId);
  const totals = totalsOf(files);
  return {
    ...totals,
    files: [...files],
    inContext: totals.totalBytes <= PROJECT_KNOWLEDGE_CONTEXT_BYTES,
    method: "project.knowledge.list",
    projectId,
    revision: knowledgeRevision(context.database, projectId),
  };
};

/**
 * The set a turn carries as context, or none when the Project has no file or
 * the set is over the context size. The search reaches a set over that size.
 */
const readProjectKnowledgeSet = (
  database: DatabaseSync,
  projectId: string,
): ProjectKnowledgeSet | undefined => {
  const { fileCount, totalBytes } = totalsOf(
    listStoredFiles(database, projectId),
  );
  if (fileCount === 0 || totalBytes > PROJECT_KNOWLEDGE_CONTEXT_BYTES)
    return undefined;
  return {
    files: database
      .prepare(
        `SELECT path, content FROM project_knowledge_files
          WHERE project_id = ? ORDER BY path`,
      )
      .all(projectId)
      .map((row) => decodeContent(row)),
    projectId,
    revision: knowledgeRevision(database, projectId),
  };
};

const sessionProjectSchema = Schema.Struct({ projectId: Schema.String });
const decodeSessionProject = Schema.decodeUnknownSync(sessionProjectSchema, {
  onExcessProperty: "error",
});

/**
 * What a turn of a Session carries of its own Project's knowledge, read at the
 * start of the turn. The set when it fits the context. Otherwise the Project
 * and revision with no file, so a conversation that received the files
 * earlier learns they no longer fit the context. None for a Session the Node
 * does not hold.
 */
export const readSessionProjectKnowledge = (
  database: DatabaseSync,
  sessionId: string,
): ProjectKnowledgeSet | undefined => {
  const stored = database
    .prepare(
      `SELECT workspaces.project_id AS projectId
         FROM sessions
         JOIN workspaces ON workspaces.workspace_id = sessions.workspace_id
        WHERE sessions.session_id = ?`,
    )
    .get(sessionId);
  if (stored === undefined) return undefined;
  const { projectId } = decodeSessionProject(stored);
  return (
    readProjectKnowledgeSet(database, projectId) ?? {
      files: [],
      projectId,
      revision: knowledgeRevision(database, projectId),
    }
  );
};
