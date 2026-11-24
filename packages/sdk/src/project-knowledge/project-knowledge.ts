import type {
  ProjectKnowledgeAddChunkParameters,
  ProjectKnowledgeAddChunkResult,
  ProjectKnowledgeAddCommitParameters,
  ProjectKnowledgeAddCommitResult,
  ProjectKnowledgeAddConfirmParameters,
  ProjectKnowledgeAddConfirmResult,
  ProjectKnowledgeAddPreviewParameters,
  ProjectKnowledgeAddPreviewResult,
  ProjectKnowledgeListParameters,
  ProjectKnowledgeListResult,
  ProjectKnowledgeRemoveConfirmParameters,
  ProjectKnowledgeRemoveConfirmResult,
  ProjectKnowledgeRemovePreviewParameters,
  ProjectKnowledgeRemovePreviewResult,
  ProjectKnowledgeSearchParameters,
  ProjectKnowledgeSearchResult,
} from "@maiaos/protocol";

import type { LocalNodeRequestOptions } from "../request/index.js";

export type ProjectKnowledgeClient = {
  readonly commitProjectKnowledgeAdd: (
    parameters: ProjectKnowledgeAddCommitParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectKnowledgeAddCommitResult>;
  readonly confirmProjectKnowledgeAdd: (
    parameters: ProjectKnowledgeAddConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectKnowledgeAddConfirmResult>;
  readonly confirmProjectKnowledgeRemove: (
    parameters: ProjectKnowledgeRemoveConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectKnowledgeRemoveConfirmResult>;
  readonly listProjectKnowledge: (
    parameters: ProjectKnowledgeListParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectKnowledgeListResult>;
  readonly previewProjectKnowledgeAdd: (
    parameters: ProjectKnowledgeAddPreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectKnowledgeAddPreviewResult>;
  readonly previewProjectKnowledgeRemove: (
    parameters: ProjectKnowledgeRemovePreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectKnowledgeRemovePreviewResult>;
  readonly searchProjectKnowledge: (
    parameters: ProjectKnowledgeSearchParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectKnowledgeSearchResult>;
  readonly sendProjectKnowledgeChunk: (
    parameters: ProjectKnowledgeAddChunkParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectKnowledgeAddChunkResult>;
};

export {
  DEFAULT_PROJECT_KNOWLEDGE_SEARCH_HITS,
  MAX_PROJECT_KNOWLEDGE_BYTES,
  MAX_PROJECT_KNOWLEDGE_CHUNK_BYTES,
  MAX_PROJECT_KNOWLEDGE_FILE_BYTES,
  MAX_PROJECT_KNOWLEDGE_FILES,
  MAX_PROJECT_KNOWLEDGE_SEARCH_HITS,
  MAX_PROJECT_KNOWLEDGE_SNIPPET_BYTES,
  MIN_PROJECT_KNOWLEDGE_TERM_CHARACTERS,
  PROJECT_KNOWLEDGE_CONTEXT_BYTES,
  type ProjectKnowledgeAddChunkParameters,
  projectKnowledgeAddChunkParametersSchema,
  type ProjectKnowledgeAddChunkResult,
  projectKnowledgeAddChunkResultSchema,
  type ProjectKnowledgeAddCommitParameters,
  projectKnowledgeAddCommitParametersSchema,
  type ProjectKnowledgeAddCommitResult,
  projectKnowledgeAddCommitResultSchema,
  type ProjectKnowledgeAddConfirmParameters,
  projectKnowledgeAddConfirmParametersSchema,
  type ProjectKnowledgeAddConfirmResult,
  projectKnowledgeAddConfirmResultSchema,
  type ProjectKnowledgeAddPreviewParameters,
  projectKnowledgeAddPreviewParametersSchema,
  type ProjectKnowledgeAddPreviewResult,
  projectKnowledgeAddPreviewResultSchema,
  type ProjectKnowledgeFile,
  type ProjectKnowledgeListParameters,
  projectKnowledgeListParametersSchema,
  type ProjectKnowledgeListResult,
  projectKnowledgeListResultSchema,
  type ProjectKnowledgeRemoveConfirmParameters,
  projectKnowledgeRemoveConfirmParametersSchema,
  type ProjectKnowledgeRemoveConfirmResult,
  projectKnowledgeRemoveConfirmResultSchema,
  type ProjectKnowledgeRemovePreviewParameters,
  projectKnowledgeRemovePreviewParametersSchema,
  type ProjectKnowledgeRemovePreviewResult,
  projectKnowledgeRemovePreviewResultSchema,
  type ProjectKnowledgeSearchParameters,
  projectKnowledgeSearchParametersSchema,
  type ProjectKnowledgeSearchResult,
  projectKnowledgeSearchResultSchema,
} from "@maiaos/protocol";
