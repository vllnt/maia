export { makeProjectLinksClient } from "./client.js";
export {
  mergeProjectLinks,
  type ProjectLinkHolder,
  type ProjectLinksAnswer,
  type ProjectLinkTag,
} from "./merge.js";
export { type ProjectLinksClient } from "./project-links.js";
export {
  isProjectLinkFolderPath,
  MAX_PROJECT_LINKS,
  type ProjectLinkChange,
  projectLinkChangeSchema,
  type ProjectLinkRecord,
  type ProjectLinksChangeConfirmParameters,
  projectLinksChangeConfirmParametersSchema,
  type ProjectLinksChangeConfirmResult,
  type ProjectLinksChangePreviewParameters,
  projectLinksChangePreviewParametersSchema,
  type ProjectLinksChangePreviewResult,
  type ProjectLinksListParameters,
  projectLinksListParametersSchema,
  type ProjectLinksListResult,
  type ProjectLinkTarget,
  projectLinkTargetSchema,
} from "@maiaos/protocol";
