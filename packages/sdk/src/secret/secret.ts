import type {
  SecretRequestParameters,
  SecretRequestResult,
  SecretSetConfirmParameters,
  SecretSetConfirmResult,
  SecretSetPreviewParameters,
  SecretSetPreviewResult,
} from "@maiaos/protocol";

import type { LocalNodeRequestOptions } from "../request/index.js";

export type SecretClient = {
  readonly confirmSecretSet: (
    parameters: SecretSetConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<SecretSetConfirmResult>;
  readonly previewSecretSet: (
    parameters: SecretSetPreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<SecretSetPreviewResult>;
  readonly requestSecret: (
    parameters: SecretRequestParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<SecretRequestResult>;
};
