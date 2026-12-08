import type {
  ProjectPageArchiveParameters,
  ProjectPageArchiveResult,
  ProjectPageCreateParameters,
  ProjectPageCreateResult,
  ProjectPageHistoryParameters,
  ProjectPageHistoryResult,
  ProjectPageListParameters,
  ProjectPageListResult,
  ProjectPageMoveParameters,
  ProjectPageMoveResult,
  ProjectPagePatchParameters,
  ProjectPagePatchResult,
  ProjectPageRestoreParameters,
  ProjectPageRestoreResult,
  ProjectPageShowParameters,
  ProjectPageShowResult,
} from "@maiaos/protocol";

import type { LocalNodeRequestOptions } from "../request/index.js";

/**
 * Project Pages: one method per `project.page.*` operation. A patch answers
 * `outcome: "conflict"` with the current blocks when another writer changed
 * a block or the Page's structure first. Nothing changed: send again with the
 * current revisions and a new command ID.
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
  readonly moveProjectPage: (
    parameters: ProjectPageMoveParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectPageMoveResult>;
  readonly patchProjectPage: (
    parameters: ProjectPagePatchParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectPagePatchResult>;
  readonly restoreProjectPage: (
    parameters: ProjectPageRestoreParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectPageRestoreResult>;
  readonly showProjectPage: (
    parameters: ProjectPageShowParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectPageShowResult>;
};
