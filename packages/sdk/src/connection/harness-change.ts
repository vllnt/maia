import {
  type ConnectionExecutor,
  type HarnessInstallConfirmParameters,
  type HarnessInstallConfirmResult,
  harnessInstallConfirmResultSchema,
  type HarnessInstallPreviewParameters,
  type HarnessInstallPreviewResult,
  harnessInstallPreviewResultSchema,
  type HarnessUpdateConfirmParameters,
  type HarnessUpdateConfirmResult,
  harnessUpdateConfirmResultSchema,
  type HarnessUpdatePreviewParameters,
  type HarnessUpdatePreviewResult,
  harnessUpdatePreviewResultSchema,
} from "@maiaos/protocol";

import type {
  EffectClient,
  LocalNodeEffectRequester,
} from "../request/effect.js";
import {
  type LocalNodeRequestOptions,
  MaiaClientError,
} from "../request/index.js";

/** Plan, then install or update Claude Code or Codex with npm. */
export type HarnessChangeClient = {
  /** Runs a previewed CLI install, then approves the installed binary. */
  readonly confirmHarnessInstall: (
    parameters: HarnessInstallConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<HarnessInstallConfirmResult>;
  /** Runs a previewed CLI update, then approves the updated binary. */
  readonly confirmHarnessUpdate: (
    parameters: HarnessUpdateConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<HarnessUpdateConfirmResult>;
  /** The exact release and folder an install would use, or why there is none. */
  readonly previewHarnessInstall: (
    parameters: HarnessInstallPreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<HarnessInstallPreviewResult>;
  /** The exact release an update would install, or why there is none. */
  readonly previewHarnessUpdate: (
    parameters: HarnessUpdatePreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<HarnessUpdatePreviewResult>;
};

type Echo = {
  readonly commandId: string;
  readonly executor: ConnectionExecutor;
  readonly inputDigest?: string;
};

/** A response for another command, CLI or preview is no answer to this request. */
const echoing = <TResult extends Echo>(
  schema: { readonly parse: (value: unknown) => TResult },
  input: HarnessInstallConfirmParameters | HarnessInstallPreviewParameters,
) => ({
  parse: (value: unknown): TResult => {
    const result = schema.parse(value);
    const digest = "inputDigest" in input ? input.inputDigest : undefined;
    if (
      result.commandId !== input.commandId ||
      result.executor !== input.executor ||
      (digest !== undefined && result.inputDigest !== digest)
    )
      throw new MaiaClientError(
        "invalid_response",
        "The CLI install response did not match the request.",
      );
    return result;
  },
});

type Operations<TError, TKey extends keyof HarnessChangeClient> = Pick<
  EffectClient<HarnessChangeClient, TError>,
  TKey
>;

/** Plan, then install Claude Code or Codex with npm; a confirm answer that does not match is an unknown outcome. */
const makeInstallOperations = <TError>(
  read: LocalNodeEffectRequester<TError>,
  mutate: LocalNodeEffectRequester<TError>,
): Operations<TError, "confirmHarnessInstall" | "previewHarnessInstall"> => ({
  confirmHarnessInstall: (parameters, options) =>
    mutate(
      { method: "harness.install.confirm", parameters },
      echoing(harnessInstallConfirmResultSchema, parameters),
      options,
    ),
  previewHarnessInstall: (parameters, options) =>
    read(
      { method: "harness.install.preview", parameters },
      echoing(harnessInstallPreviewResultSchema, parameters),
      options,
    ),
});

/** Plan, then update a Claude Code or Codex that npm installed for this user. */
const makeUpdateOperations = <TError>(
  read: LocalNodeEffectRequester<TError>,
  mutate: LocalNodeEffectRequester<TError>,
): Operations<TError, "confirmHarnessUpdate" | "previewHarnessUpdate"> => ({
  confirmHarnessUpdate: (parameters, options) =>
    mutate(
      { method: "harness.update.confirm", parameters },
      echoing(harnessUpdateConfirmResultSchema, parameters),
      options,
    ),
  previewHarnessUpdate: (parameters, options) =>
    read(
      { method: "harness.update.preview", parameters },
      echoing(harnessUpdatePreviewResultSchema, parameters),
      options,
    ),
});

export const makeHarnessChangeOperations = <TError>(
  read: LocalNodeEffectRequester<TError>,
  mutate: LocalNodeEffectRequester<TError>,
) => ({
  ...makeInstallOperations(read, mutate),
  ...makeUpdateOperations(read, mutate),
});
