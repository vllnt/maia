import { createHash } from "node:crypto";

import { Effect } from "effect";

import { makePreviewProofs } from "../../session/preview-proof/index.js";
import type { NodeDatabaseResource } from "../../storage/database/index.js";

type KnowledgeOperations = Pick<
  NodeDatabaseResource,
  "executeProjectKnowledgeRequest"
>;
type KnowledgeRequest = Parameters<
  KnowledgeOperations["executeProjectKnowledgeRequest"]
>[0]["request"];

/** What one change to a Project's knowledge names: the Project, the revision it replaces and its command. */
export type ProjectKnowledgeChange = {
  readonly commandId: string;
  readonly expectedRevision: string;
  readonly projectId: string;
};

type Upload = {
  readonly bytes: Buffer;
  readonly path: string;
  readonly sha256: string;
};

const notAPreview = "The result is not a preview.";

const runnerOf = (database: KnowledgeOperations, actorId: string) => {
  const previewProofs = makePreviewProofs(new Uint8Array(32).fill(7));
  return (request: KnowledgeRequest) =>
    database.executeProjectKnowledgeRequest({
      actorId,
      previewProofs,
      request,
    });
};

const uploadOf = ([path, text]: readonly [string, string]): Upload => {
  const bytes = Buffer.from(text, "utf8");
  return {
    bytes,
    path,
    sha256: `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
  };
};

const confirmationOf = (preview: {
  readonly inputDigest: string;
  readonly proof: string;
  readonly validUntil: string;
}) => ({
  inputDigest: preview.inputDigest,
  proof: preview.proof,
  validUntil: preview.validUntil,
});

const addParameters = (
  change: ProjectKnowledgeChange,
  uploads: readonly Upload[],
) => ({
  commandId: change.commandId,
  expectedRevision: change.expectedRevision,
  files: uploads.map(({ bytes, path, sha256 }) => ({
    bytes: bytes.byteLength,
    path,
    sha256,
  })),
  projectId: change.projectId,
});

const chunkOf = (
  change: ProjectKnowledgeChange,
  { bytes, path, sha256 }: Upload,
): KnowledgeRequest => ({
  method: "project.knowledge.add.chunk",
  parameters: {
    commandId: change.commandId,
    data: bytes.toString("base64"),
    offset: 0,
    path,
    projectId: change.projectId,
    sha256,
  },
});

/**
 * Adds files the way a person does: previews the change, confirms what the
 * preview returned, sends each file whole and commits.
 */
export const addProjectKnowledge = (
  database: KnowledgeOperations,
  actorId: string,
  change: ProjectKnowledgeChange & {
    readonly files: readonly (readonly [path: string, text: string])[];
  },
) => {
  const run = runnerOf(database, actorId);
  const uploads = change.files.map(uploadOf);
  const parameters = addParameters(change, uploads);
  return Effect.gen(function* () {
    const previewed = yield* run({
      method: "project.knowledge.add.preview",
      parameters,
    });
    if (previewed.method !== "project.knowledge.add.preview")
      return yield* Effect.die(notAPreview);
    yield* run({
      method: "project.knowledge.add.confirm",
      parameters: { ...parameters, ...confirmationOf(previewed) },
    });
    yield* Effect.forEach(uploads, (upload) => run(chunkOf(change, upload)), {
      discard: true,
    });
    return yield* run({
      method: "project.knowledge.add.commit",
      parameters: { commandId: change.commandId, projectId: change.projectId },
    });
  });
};

/** Removes files the way a person does: previews the change, then confirms what the preview returned. */
export const removeProjectKnowledge = (
  database: KnowledgeOperations,
  actorId: string,
  change: ProjectKnowledgeChange & { readonly paths: readonly string[] },
) => {
  const run = runnerOf(database, actorId);
  const parameters = {
    commandId: change.commandId,
    expectedRevision: change.expectedRevision,
    paths: change.paths,
    projectId: change.projectId,
  };
  return Effect.gen(function* () {
    const previewed = yield* run({
      method: "project.knowledge.remove.preview",
      parameters,
    });
    if (previewed.method !== "project.knowledge.remove.preview")
      return yield* Effect.die(notAPreview);
    return yield* run({
      method: "project.knowledge.remove.confirm",
      parameters: { ...parameters, ...confirmationOf(previewed) },
    });
  });
};
