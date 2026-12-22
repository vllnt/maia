import type {
  LocalNodeClient,
  SkillsSyncConfirmResult,
  SkillsSyncPreviewResult,
} from "@maiaos/sdk";

import {
  busyText,
  type PreviewConfirmRun,
  type PreviewConfirmState,
} from "../../../command/index.js";
import { readOnce } from "../../../host/index.js";

/** The one change this screen previews: restore the set the Workspace pinned before its current one. */
export type Rollback = { readonly kind: "rollback" };

export const ROLLBACK: Rollback = { kind: "rollback" };

/** Where a rollback is: from nothing asked to the receipt, or the reason it stopped. */
export type RollbackState = PreviewConfirmState<
  SkillsSyncPreviewResult,
  SkillsSyncConfirmResult
>;

type Failed = Extract<RollbackState, { readonly status: "failed" }>;

/** One read of a Workspace's pin and how each skill on this Node stands against it. */
export const showRead = (client: LocalNodeClient, workspace: string) =>
  readOnce((options) => client.showSkillsSync({ workspace }, options));

/**
 * The two requests of a rollback: the Node's preview, then the confirmation
 * that sends back what the preview bound (its revision, proof and expiry).
 */
export const rollbackRun = (
  client: LocalNodeClient,
  workspace: string,
): PreviewConfirmRun<
  Rollback,
  SkillsSyncPreviewResult,
  SkillsSyncConfirmResult
> => ({
  confirm: (change, preview, { commandId, options }) =>
    client.confirmSkillsSync(
      {
        change,
        commandId,
        inputDigest: preview.inputDigest,
        proof: preview.proof,
        revision: preview.revision,
        validUntil: preview.validUntil,
        workspace,
      },
      options,
    ),
  preview: (change, { commandId, options }) =>
    client.previewSkillsSync({ change, commandId, workspace }, options),
});

/** Words for the Node's codes, whether the command classes a refusal as `unknown` or as `invalid`. */
const CODE_TEXT: ReadonlyMap<string, string> = new Map([
  [
    "configuration_conflict",
    "A local skill edit appeared since the preview. The Node kept it and restored nothing. Preview again.",
  ],
  ["configuration_invalid", "This Workspace has no earlier set to restore."],
  [
    "storage_corrupt",
    "The earlier set no longer matches its digests, so the Node will not restore it.",
  ],
]);

/** Why a rollback did not complete, in the words a person reads; a refusal is never hidden. */
export const failureText = (failure: Failed): string => {
  switch (failure.reason) {
    case "busy":
      return busyText(failure);
    case "conflict":
      return failure.stage === "confirm"
        ? "The Workspace's pin changed since the preview, or the preview expired. Preview again."
        : "The Workspace changed. Read it again, then preview.";
    case "denied":
      return "This session may not roll back skills.";
    case "invalid":
    case "unknown":
      return (
        (failure.code === undefined
          ? undefined
          : CODE_TEXT.get(failure.code)) ?? "The Node refused the rollback."
      );
    case "offline":
      return failure.stage === "preview"
        ? "The Node did not answer. Try again."
        : "The Node did not answer, so the rollback may already be recorded. Try again to find out.";
    case "unavailable":
      return "This Node does not offer skills sync (skills.sync.preview and skills.sync.confirm) yet.";
  }
};
