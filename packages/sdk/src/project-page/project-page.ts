import type {
  ProjectPageArchiveParameters,
  ProjectPageArchiveResult,
  ProjectPageCreateParameters,
  ProjectPageCreateResult,
  ProjectPageHistoryParameters,
  ProjectPageHistoryResult,
  ProjectPageListParameters,
  ProjectPageListResult,
  ProjectPagePatchParameters,
  ProjectPagePatchResult,
  ProjectPageReorderParameters,
  ProjectPageReorderResult,
  ProjectPageRestoreParameters,
  ProjectPageRestoreResult,
  ProjectPageShowParameters,
  ProjectPageShowResult,
} from "@maiaos/protocol";

import type { LocalNodeRequestOptions } from "../request/index.js";

/**
 * Project Pages: one method per `project.page.*` operation. A patch answers
 * `outcome: "conflict"` with the current blocks when another writer moved a
 * block or the Page's structure; the Node wrote nothing, so resend with a
 * new command ID.
 */
export type ProjectPageClient = {
  readonly archiveProjectPage: (
    parameters: ProjectPageArchiveParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectPageArchiveResult>;
  readonly createProjectPage: (
    parameters: ProjectPageCreateParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectPageCreateResult>;
  readonly listProjectPageHistory: (
    parameters: ProjectPageHistoryParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectPageHistoryResult>;
  readonly listProjectPages: (
    parameters: ProjectPageListParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectPageListResult>;
  readonly patchProjectPage: (
    parameters: ProjectPagePatchParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectPagePatchResult>;
  readonly reorderProjectPages: (
    parameters: ProjectPageReorderParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectPageReorderResult>;
  readonly restoreProjectPage: (
    parameters: ProjectPageRestoreParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectPageRestoreResult>;
  readonly showProjectPage: (
    parameters: ProjectPageShowParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectPageShowResult>;
};
