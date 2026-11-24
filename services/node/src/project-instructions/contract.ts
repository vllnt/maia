import type { DatabaseSync } from "node:sqlite";

import type {
  LocalNodeRequestPayload,
  LocalNodeSuccessResult,
} from "@maiaos/protocol";

import type { PreviewProofs } from "../session/preview-proof/index.js";

const PROJECT_INSTRUCTIONS_METHODS = [
  "project.instructions.change.confirm",
  "project.instructions.change.preview",
  "project.instructions.show",
] as const;

export type ProjectInstructionsRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: (typeof PROJECT_INSTRUCTIONS_METHODS)[number] }
>;
export type ProjectInstructionsResult = Extract<
  LocalNodeSuccessResult,
  { readonly method: (typeof PROJECT_INSTRUCTIONS_METHODS)[number] }
>;

export type ProjectInstructionsStoreContext = {
  readonly actorId: string;
  readonly database: DatabaseSync;
  readonly now: string;
  readonly previewProofs: PreviewProofs;
};

const PROJECT_INSTRUCTIONS_METHOD_SET: ReadonlySet<string> = new Set(
  PROJECT_INSTRUCTIONS_METHODS,
);

export const isProjectInstructionsRequest = (
  request: LocalNodeRequestPayload,
): request is ProjectInstructionsRequest =>
  PROJECT_INSTRUCTIONS_METHOD_SET.has(request.method);

/** Each Project's instructions keep their own journal stream, named by the Project. */
export const PROJECT_INSTRUCTIONS_AGGREGATE = "project-instructions";

/** A preview stays confirmable this long; a person confirms within it. */
export const PROJECT_INSTRUCTIONS_PREVIEW_TTL_MS = 30_000;
