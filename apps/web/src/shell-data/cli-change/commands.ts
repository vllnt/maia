import {
  type ConnectionExecutor,
  type HarnessChangePreview,
  type HarnessInstallConfirmResult,
  type HarnessUpdateConfirmResult,
  VENDOR_EXECUTOR_IDS,
} from "@maiaos/sdk";
import { Effect } from "effect";

import {
  type Connection,
  type WriteFailure,
  writeNode,
} from "../../connection";
import type { CliChangeRequest } from "../../preview-shell/cli-change";

/** The confirmation of a CLI install or update: the installed build and its receipts. */
export type CliChangeConfirmed =
  HarnessInstallConfirmResult | HarnessUpdateConfirmResult;

/** The vendor CLI a row names; a row of any other CLI has nothing to install or sign in. */
export const vendorOf = (
  executorId: string,
): Effect.Effect<ConnectionExecutor, WriteFailure> => {
  const found = VENDOR_EXECUTOR_IDS.find((id) => id === executorId);
  return found === undefined
    ? Effect.fail({ text: "Maia runs only Claude Code and Codex accounts." })
    : Effect.succeed(found);
};

/**
 * The Node's plan for installing or updating one CLI (`harness.install.preview`,
 * `harness.update.preview`): the exact release and folder, or why it offers none.
 */
export const previewCliChange = ({
  change,
  executorId,
}: CliChangeRequest): Effect.Effect<
  HarnessChangePreview,
  WriteFailure,
  Connection
> =>
  vendorOf(executorId).pipe(
    Effect.flatMap((executor) =>
      writeNode<HarnessChangePreview>((client, call) =>
        change === "install"
          ? client.previewHarnessInstall(
              { commandId: call.commandId, executor },
              call.options,
            )
          : client.previewHarnessUpdate(
              { commandId: call.commandId, executor },
              call.options,
            ),
      ),
    ),
  );

const NOTHING_TO_CONFIRM: WriteFailure = {
  text: "The Node offered nothing to confirm. Ask it again.",
};

/**
 * Confirms the previewed plan as the same command with its digest and proof;
 * the Node installs the release, approves the new binary and gives both receipts.
 */
export const confirmCliChange = (
  preview: HarnessChangePreview,
): Effect.Effect<CliChangeConfirmed, WriteFailure, Connection> => {
  if (preview.state !== "ready") return Effect.fail(NOTHING_TO_CONFIRM);
  const parameters = {
    commandId: preview.commandId,
    executor: preview.executor,
    inputDigest: preview.inputDigest,
    proof: preview.proof,
  };
  return writeNode<CliChangeConfirmed>(
    (client, call) =>
      preview.method === "harness.install.preview"
        ? client.confirmHarnessInstall(parameters, call.options)
        : client.confirmHarnessUpdate(parameters, call.options),
    preview.commandId,
  );
};
