export type { PresentationClient } from "./client.js";
export { makePresentationClient } from "./client.js";
export type {
  PresentationCatalogParameters,
  PresentationCatalogResult,
  PresentationDirectoryParameters,
  PresentationDirectoryResult,
  PresentationSpec,
} from "@maiaos/protocol";
export {
  PRESENTATION_CATALOG_DIGEST,
  PRESENTATION_CATALOG_VERSION,
  presentationCatalogParametersSchema,
  presentationCatalogResultSchema,
  presentationDirectoryParametersSchema,
  presentationDirectoryResultSchema,
  presentationSpecSchema,
} from "@maiaos/protocol";
