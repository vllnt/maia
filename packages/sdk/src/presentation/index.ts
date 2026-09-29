export type { PresentationClient } from "./client.js";
export { makePresentationClient } from "./client.js";
export type {
  PresentationCatalogParameters,
  PresentationCatalogResult,
  PresentationDirectoryParameters,
  PresentationDirectoryResult,
  PresentationProjectListParameters,
  PresentationProjectListResult,
  PresentationProjectSpec,
  PresentationSessionListParameters,
  PresentationSessionListResult,
  PresentationSessionSpec,
  PresentationSpec,
} from "@maiaos/protocol";
export {
  PRESENTATION_CATALOG_DIGEST,
  PRESENTATION_CATALOG_VERSION,
  presentationCatalogParametersSchema,
  presentationCatalogResultSchema,
  presentationDirectoryParametersSchema,
  presentationDirectoryResultSchema,
  presentationProjectListParametersSchema,
  presentationProjectListResultSchema,
  presentationProjectSpecSchema,
  presentationSessionListParametersSchema,
  presentationSessionListResultSchema,
  presentationSessionSpecSchema,
  presentationSpecSchema,
} from "@maiaos/protocol";
