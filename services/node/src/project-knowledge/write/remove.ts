import type { DatabaseSync } from "node:sqlite";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import { findPersistedCommand } from "../../storage/journal/index.js";
import {
  type KnowledgeRequestOf,
  type KnowledgeResultOf,
  listStoredFiles,
  type ProjectKnowledgeStoreContext,
  requireProject,
  requireRevision,
  type StoredKnowledgeFile,
  totalsOf,
} from "../stored/index.js";

import {
  commitKnowledgeChange,
  type KnowledgeChange,
  removeResultFromCommand,
} from "./change.js";
import {
  commandIdentity,
  mintConfirmation,
  removeInputDigest,
  requireConfirmation,
} from "./confirmation.js";

/** The files a removal leaves; a path with no file refuses the whole removal and names the path. */
const filesLeftBy = (
  stored: readonly StoredKnowledgeFile[],
  paths: readonly string[],
): readonly StoredKnowledgeFile[] => {
  const held = new Set(stored.map(({ path }) => path));
  const absent = paths.find((path) => !held.has(path));
  if (absent !== undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      `The Project has no knowledge file at ${absent}.`,
    );
  const gone = new Set(paths);
  return stored.filter(({ path }) => !gone.has(path));
};

/** What a removal shows before it deletes: the set it would leave, and a proof to confirm it with. */
export const previewRemove = (
  context: ProjectKnowledgeStoreContext,
  request: KnowledgeRequestOf<"project.knowledge.remove.preview">,
): KnowledgeResultOf<"project.knowledge.remove.preview"> => {
  const { parameters } = request;
  requireProject(context.database, parameters.projectId);
  requireRevision(
    context.database,
    parameters.projectId,
    parameters.expectedRevision,
  );
  const left = filesLeftBy(
    listStoredFiles(context.database, parameters.projectId),
    parameters.paths,
  );
  return {
    ...parameters,
    ...mintConfirmation(
      context,
      removeInputDigest(context.actorId, parameters),
    ),
    ...totalsOf(left),
    actorId: context.actorId,
    method: "project.knowledge.remove.preview",
  };
};

const deleteFiles = (
  database: DatabaseSync,
  projectId: string,
  paths: readonly string[],
): void => {
  paths.forEach((path) => {
    database
      .prepare(
        "DELETE FROM project_knowledge_files WHERE project_id = ? AND path = ?",
      )
      .run(projectId, path);
  });
};

type RemoveParameters =
  KnowledgeRequestOf<"project.knowledge.remove.confirm">["parameters"];

const plannedRemove = (
  context: ProjectKnowledgeStoreContext,
  parameters: RemoveParameters,
  bound: Pick<KnowledgeChange, "identity"> & { readonly inputDigest: string },
): KnowledgeChange => {
  const { database } = context;
  const { expectedRevision, paths, projectId } = parameters;
  requireProject(database, projectId);
  requireConfirmation(context, bound.inputDigest, parameters);
  requireRevision(database, projectId, expectedRevision);
  const left = filesLeftBy(listStoredFiles(database, projectId), paths);
  return {
    identity: bound.identity,
    mutate: () => {
      deleteFiles(database, projectId, paths);
    },
    previousRevision: expectedRevision,
    projectId,
    result: {
      ...totalsOf(left),
      inputDigest: bound.inputDigest,
      removed: paths.length,
    },
  };
};

/**
 * Deletes the previewed files at the revision the preview saw, under a
 * receipt and a change event. A retry of a landed removal returns its first
 * receipt, even after the preview expired.
 */
export const confirmRemove = (
  context: ProjectKnowledgeStoreContext,
  request: KnowledgeRequestOf<"project.knowledge.remove.confirm">,
): KnowledgeResultOf<"project.knowledge.remove.confirm"> => {
  const { parameters } = request;
  const { actorId, database } = context;
  const inputDigest = removeInputDigest(actorId, parameters);
  const identity = commandIdentity(
    actorId,
    "project.knowledge.remove.confirm",
    {
      bound: inputDigest,
      commandId: parameters.commandId,
    },
  );
  const prior = findPersistedCommand(database, identity);
  if (prior !== undefined) return removeResultFromCommand(parameters, prior);
  return removeResultFromCommand(
    parameters,
    commitKnowledgeChange(
      context,
      plannedRemove(context, parameters, { identity, inputDigest }),
    ),
  );
};
