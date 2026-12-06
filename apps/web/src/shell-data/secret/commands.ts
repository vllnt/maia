import { nextCompactId } from "@maiaos/client-core/id-generator";
import type {
  SecretSetConfirmResult,
  SecretSetPreviewResult,
} from "@maiaos/sdk";
import { Effect } from "effect";

import {
  type Connection,
  type WriteFailure,
  writeNode,
} from "../../connection";
import type { SecretAsk, SecretSet } from "../../preview-shell/secrets";

/** Where the preview says the value may go and who may use it: the binding the confirmation repeats. */
const bindingOf = ({
  header,
  origin,
  projectId,
  workspaceId,
}: SecretSetPreviewResult) => ({
  ...(header === undefined ? {} : { header }),
  ...(origin === undefined ? {} : { origin }),
  ...(projectId === undefined ? {} : { projectId }),
  ...(workspaceId === undefined ? {} : { workspaceId }),
});

/** Asks the Node what a set of `ask` would bind (`secret.set.preview`); nothing changes yet. */
const previewSet = (ask: SecretAsk, commandId: string) =>
  writeNode<SecretSetPreviewResult>(
    (client, call) =>
      client.previewSecretSet(
        {
          commandId: call.commandId,
          ...(ask.header === undefined ? {} : { header: ask.header }),
          name: ask.name,
          origin: ask.origin,
        },
        call.options,
      ),
    commandId,
  );

/** Sends the value under the exact preview the Node bound (`secret.set.confirm`). */
const confirmSet = (
  preview: SecretSetPreviewResult,
  commandId: string,
  value: string,
) =>
  writeNode<SecretSetConfirmResult>(
    (client, call) =>
      client.confirmSecretSet(
        {
          ...bindingOf(preview),
          commandId: call.commandId,
          expectedRevision: preview.expectedRevision,
          expiresAt: preview.expiresAt,
          inputDigest: preview.inputDigest,
          name: preview.name,
          secretValue: value,
        },
        call.options,
      ),
    commandId,
  );

/**
 * Sets the secret a Session asked for, as `maia secret set` does: the Node
 * previews the name and where the value goes, taking its scope from the
 * open requests for that name, then takes the value under that exact
 * preview. One command ID names both steps of this set; a new submit is a
 * new command, which the Node refuses once the name holds a value. `value`
 * is an argument alone: the program keeps it in no state, and no failure
 * or result carries it.
 */
export const setSecret = (
  ask: SecretAsk,
  value: string,
): Effect.Effect<SecretSet, WriteFailure, Connection> =>
  Effect.gen(function* () {
    const commandId = yield* nextCompactId("command");
    const preview = yield* previewSet(ask, commandId);
    const set = yield* confirmSet(preview, commandId, value);
    return {
      delivery: set.delivery,
      name: set.name,
      receiptId: set.receipt.receiptId,
    };
  });
