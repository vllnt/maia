import type {
  ProjectLinksChangeConfirmParameters,
  ProjectLinksChangeConfirmResult,
  ProjectLinksChangePreviewParameters,
  ProjectLinksChangePreviewResult,
  ProjectLinksListParameters,
  ProjectLinksListResult,
} from "@maiaos/protocol";

import type { LocalNodeRequestOptions } from "../request/index.js";

/**
 * A Project's links on one Node. `listProjectLinks` is the read a client
 * calls on every Node it reaches, then merges with `mergeProjectLinks`.
 */
export type ProjectLinksClient = {
  readonly confirmProjectLinkChange: (
    parameters: ProjectLinksChangeConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectLinksChangeConfirmResult>;
  readonly listProjectLinks: (
    parameters: ProjectLinksListParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectLinksListResult>;
  readonly previewProjectLinkChange: (
    parameters: ProjectLinksChangePreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectLinksChangePreviewResult>;
};
