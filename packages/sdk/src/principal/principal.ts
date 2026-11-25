import type {
  PrincipalConfirmParameters,
  PrincipalConfirmResult,
  PrincipalPreviewParameters,
  PrincipalPreviewResult,
  PrincipalShowResult,
} from "@maiaos/protocol";

import type { LocalNodeRequestOptions } from "../request/index.js";

export type PrincipalClient = {
  readonly confirmPrincipal: (
    parameters: PrincipalConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<PrincipalConfirmResult>;
  readonly previewPrincipal: (
    parameters: PrincipalPreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<PrincipalPreviewResult>;
  readonly showPrincipals: (
    options: LocalNodeRequestOptions,
  ) => Promise<PrincipalShowResult>;
};
