import type {
  SecretHttpParameters,
  SecretHttpResult,
  SecretReferenceParameters,
  SecretReferenceResult,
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
  readonly referenceSecret: (
    parameters: SecretReferenceParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<SecretReferenceResult>;
  readonly requestSecret: (
    parameters: SecretRequestParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<SecretRequestResult>;
  readonly sendSecretHttp: (
    parameters: SecretHttpParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<SecretHttpResult>;
};
