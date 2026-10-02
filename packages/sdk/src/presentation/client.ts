import type {
  PresentationCatalogParameters,
  PresentationCatalogResult,
  PresentationDirectoryParameters,
  PresentationDirectoryResult,
  PresentationProjectListParameters,
  PresentationProjectListResult,
  PresentationSessionListParameters,
  PresentationSessionListResult,
} from "@maiaos/protocol";

import { fromPromiseRequester, toPromiseClient } from "../request/effect.js";
import type {
  LocalNodeRequester,
  LocalNodeRequestOptions,
} from "../request/index.js";

import { makePresentationOperations } from "./effect.js";

export type PresentationClient = {
  readonly showPresentationCatalog: (
    parameters: PresentationCatalogParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<PresentationCatalogResult>;
  readonly showProjectList: (
    parameters: PresentationProjectListParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<PresentationProjectListResult>;
  readonly showSessionList: (
    parameters: PresentationSessionListParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<PresentationSessionListResult>;
  readonly showWorkspaceDirectory: (
    parameters: PresentationDirectoryParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<PresentationDirectoryResult>;
};

export const makePresentationClient = (
  request: LocalNodeRequester,
): PresentationClient =>
  toPromiseClient<PresentationClient>(
    makePresentationOperations(fromPromiseRequester(request)),
  );
