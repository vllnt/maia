import type { DatabaseSync } from "node:sqlite";

import type {
  LocalNodeRequestPayload,
  LocalNodeSuccessResult,
} from "@maiaos/protocol";

import type { PreviewProofs } from "../../session/preview-proof/index.js";

const PROJECT_KNOWLEDGE_METHODS = [
  "project.knowledge.add.chunk",
  "project.knowledge.add.commit",
  "project.knowledge.add.confirm",
  "project.knowledge.add.preview",
  "project.knowledge.list",
  "project.knowledge.remove.confirm",
  "project.knowledge.remove.preview",
  "project.knowledge.search",
] as const;

export type ProjectKnowledgeMethod = (typeof PROJECT_KNOWLEDGE_METHODS)[number];

export type ProjectKnowledgeRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: ProjectKnowledgeMethod }
>;
export type ProjectKnowledgeResult = Extract<
  LocalNodeSuccessResult,
  { readonly method: ProjectKnowledgeMethod }
>;

/** The request of one Project knowledge method. */
export type KnowledgeRequestOf<TMethod extends ProjectKnowledgeMethod> =
  Extract<ProjectKnowledgeRequest, { readonly method: TMethod }>;
/** The result of one Project knowledge method. */
export type KnowledgeResultOf<TMethod extends ProjectKnowledgeMethod> = Extract<
  ProjectKnowledgeResult,
  { readonly method: TMethod }
>;

/** The operator's requests: every method but the search, which a Session of the Project runs. */
export type ProjectKnowledgeOperatorRequest = Exclude<
  ProjectKnowledgeRequest,
  { readonly method: "project.knowledge.search" }
>;
export type ProjectKnowledgeOperatorResult = Exclude<
  ProjectKnowledgeResult,
  { readonly method: "project.knowledge.search" }
>;
export type ProjectKnowledgeSearchRequest = Extract<
  ProjectKnowledgeRequest,
  { readonly method: "project.knowledge.search" }
>;
export type ProjectKnowledgeSearchResult = Extract<
  ProjectKnowledgeResult,
  { readonly method: "project.knowledge.search" }
>;

export type ProjectKnowledgeStoreContext = {
  readonly actorId: string;
  readonly database: DatabaseSync;
  readonly now: string;
  readonly previewProofs: PreviewProofs;
};

const PROJECT_KNOWLEDGE_METHOD_SET: ReadonlySet<string> = new Set(
  PROJECT_KNOWLEDGE_METHODS,
);

export const isProjectKnowledgeRequest = (
  request: LocalNodeRequestPayload,
): request is ProjectKnowledgeRequest =>
  PROJECT_KNOWLEDGE_METHOD_SET.has(request.method);

/** Each Project's knowledge files keep one journal stream, named by the Project. */
export const PROJECT_KNOWLEDGE_AGGREGATE = "project-knowledge";
