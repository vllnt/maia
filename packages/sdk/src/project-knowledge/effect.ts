import {
  type ProjectKnowledgeAddChunkParameters,
  projectKnowledgeAddChunkResultSchema,
  type ProjectKnowledgeAddCommitParameters,
  projectKnowledgeAddCommitResultSchema,
  type ProjectKnowledgeAddConfirmParameters,
  projectKnowledgeAddConfirmResultSchema,
  type ProjectKnowledgeAddPreviewParameters,
  projectKnowledgeAddPreviewResultSchema,
  type ProjectKnowledgeListParameters,
  projectKnowledgeListResultSchema,
  type ProjectKnowledgeRemoveConfirmParameters,
  projectKnowledgeRemoveConfirmResultSchema,
  type ProjectKnowledgeRemovePreviewParameters,
  projectKnowledgeRemovePreviewResultSchema,
  type ProjectKnowledgeSearchParameters,
  projectKnowledgeSearchResultSchema,
} from "@maiaos/protocol";

import {
  type EffectClient,
  type LocalNodeEffectRequester,
  verifiedMutation,
} from "../request/effect.js";
import { MaiaClientError } from "../request/index.js";

import type { ProjectKnowledgeClient } from "./project-knowledge.js";

const requireMatch = (matches: boolean): void => {
  if (!matches)
    throw new MaiaClientError(
      "invalid_response",
      "The Project knowledge response did not match the request.",
    );
};

type ManifestFile = {
  readonly bytes: number;
  readonly path: string;
  readonly sha256: string;
};

const sameFiles = (
  left: readonly ManifestFile[],
  right: readonly ManifestFile[],
): boolean =>
  left.length === right.length &&
  left.every(
    (file, index) =>
      file.path === right[index]?.path &&
      file.bytes === right[index].bytes &&
      file.sha256 === right[index].sha256,
  );

const samePaths = (
  left: readonly string[],
  right: readonly string[],
): boolean =>
  left.length === right.length &&
  left.every((path, index) => path === right[index]);

/** The raw byte count of a padded base64 string the protocol schema already accepted. */
const base64Bytes = (data: string): number =>
  (data.length / 4) * 3 - (data.length - data.replace(/=+$/u, "").length);

const parseList = (value: unknown, input: ProjectKnowledgeListParameters) => {
  const result = projectKnowledgeListResultSchema.parse(value);
  requireMatch(result.projectId === input.projectId);
  return result;
};
const parseSearch = (
  value: unknown,
  input: ProjectKnowledgeSearchParameters,
) => {
  const result = projectKnowledgeSearchResultSchema.parse(value);
  requireMatch(
    (input.projectId === undefined || result.projectId === input.projectId) &&
      (input.limit === undefined || result.hits.length <= input.limit),
  );
  return result;
};
const parseAddPreview = (
  value: unknown,
  input: ProjectKnowledgeAddPreviewParameters,
) => {
  const result = projectKnowledgeAddPreviewResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.expectedRevision === input.expectedRevision &&
      result.projectId === input.projectId &&
      sameFiles(result.files, input.files),
  );
  return result;
};
const parseAddConfirm = (
  value: unknown,
  input: ProjectKnowledgeAddConfirmParameters,
) => {
  const result = projectKnowledgeAddConfirmResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.expectedRevision === input.expectedRevision &&
      result.inputDigest === input.inputDigest &&
      result.projectId === input.projectId,
  );
  return result;
};
const parseChunk = (
  value: unknown,
  input: ProjectKnowledgeAddChunkParameters,
) => {
  const result = projectKnowledgeAddChunkResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.path === input.path &&
      result.offset === input.offset &&
      result.bytes === base64Bytes(input.data),
  );
  return result;
};
const parseCommit = (
  value: unknown,
  input: ProjectKnowledgeAddCommitParameters,
) => {
  const result = projectKnowledgeAddCommitResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.projectId === input.projectId,
  );
  return result;
};
const parseRemovePreview = (
  value: unknown,
  input: ProjectKnowledgeRemovePreviewParameters,
) => {
  const result = projectKnowledgeRemovePreviewResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.expectedRevision === input.expectedRevision &&
      result.projectId === input.projectId &&
      samePaths(result.paths, input.paths),
  );
  return result;
};
const parseRemoveConfirm = (
  value: unknown,
  input: ProjectKnowledgeRemoveConfirmParameters,
) => {
  const result = projectKnowledgeRemoveConfirmResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.expectedRevision === input.expectedRevision &&
      result.inputDigest === input.inputDigest &&
      result.projectId === input.projectId &&
      result.removed <= input.paths.length,
  );
  return result;
};

type KnowledgeOperations<
  TError,
  TName extends keyof ProjectKnowledgeClient,
> = Pick<EffectClient<ProjectKnowledgeClient, MaiaClientError | TError>, TName>;

const makeReadOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): KnowledgeOperations<
  TError,
  "listProjectKnowledge" | "searchProjectKnowledge"
> => ({
  listProjectKnowledge: (parameters, options) =>
    request(
      { method: "project.knowledge.list", parameters },
      { parse: (value) => parseList(value, parameters) },
      options,
    ),
  searchProjectKnowledge: (parameters, options) =>
    request(
      { method: "project.knowledge.search", parameters },
      { parse: (value) => parseSearch(value, parameters) },
      options,
    ),
});

const makeAddOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): KnowledgeOperations<
  TError,
  "confirmProjectKnowledgeAdd" | "previewProjectKnowledgeAdd"
> => ({
  confirmProjectKnowledgeAdd: (parameters, options) =>
    verifiedMutation(
      request(
        { method: "project.knowledge.add.confirm", parameters },
        { parse: (value) => parseAddConfirm(value, parameters) },
        options,
      ),
      options,
    ),
  previewProjectKnowledgeAdd: (parameters, options) =>
    request(
      { method: "project.knowledge.add.preview", parameters },
      { parse: (value) => parseAddPreview(value, parameters) },
      options,
    ),
});

const makeUploadOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): KnowledgeOperations<
  TError,
  "commitProjectKnowledgeAdd" | "sendProjectKnowledgeChunk"
> => ({
  commitProjectKnowledgeAdd: (parameters, options) =>
    verifiedMutation(
      request(
        { method: "project.knowledge.add.commit", parameters },
        { parse: (value) => parseCommit(value, parameters) },
        options,
      ),
      options,
    ),
  sendProjectKnowledgeChunk: (parameters, options) =>
    request(
      { method: "project.knowledge.add.chunk", parameters },
      { parse: (value) => parseChunk(value, parameters) },
      options,
    ),
});

const makeRemoveOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): KnowledgeOperations<
  TError,
  "confirmProjectKnowledgeRemove" | "previewProjectKnowledgeRemove"
> => ({
  confirmProjectKnowledgeRemove: (parameters, options) =>
    verifiedMutation(
      request(
        { method: "project.knowledge.remove.confirm", parameters },
        { parse: (value) => parseRemoveConfirm(value, parameters) },
        options,
      ),
      options,
    ),
  previewProjectKnowledgeRemove: (parameters, options) =>
    request(
      { method: "project.knowledge.remove.preview", parameters },
      { parse: (value) => parseRemovePreview(value, parameters) },
      options,
    ),
});

/**
 * Project knowledge files. A confirmation or a commit whose acknowledgement
 * fails verification reports `outcome_unknown`: reconcile the original
 * command ID, because the Node may have recorded the receipt.
 */
export const makeProjectKnowledgeOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<ProjectKnowledgeClient, MaiaClientError | TError> => ({
  ...makeReadOperations(request),
  ...makeAddOperations(request),
  ...makeUploadOperations(request),
  ...makeRemoveOperations(request),
});
