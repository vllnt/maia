import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import {
  MaiaClientError,
  type PairingConfirmParameters,
  pairingConfirmParametersSchema,
  type PairingConfirmResult,
  type PairingPreviewParameters,
  pairingPreviewParametersSchema,
  type PairingPreviewResult,
  type PairingShowResult,
  type ProtocolError,
} from "@maiaos/sdk";
import type {
  PairingRedeemEffectOptions,
  PairingRedeemSaved,
} from "@maiaos/sdk/node/effect";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";

import type {
  CliNodeEffect,
  CliNodeOperations,
  CliNodeResult,
} from "../local-node/index.js";

/** What the client reports of a redemption: the Node's answer, or why none arrived. */
const redeemError = (error: unknown): ProtocolError => {
  if (!(error instanceof MaiaClientError))
    return {
      code: "node_unavailable",
      message: "The Maia Node of this pairing could not be reached.",
      retryable: true,
    };
  const { code, message, remoteError } = error;
  if (remoteError !== undefined) return remoteError;
  if (code === "invalid_request")
    return { code: "invalid_argument", message, retryable: false };
  if (code === "outcome_unknown")
    return { code: "outcome_unknown", message, retryable: false };
  return { code: "node_unavailable", message, retryable: true };
};

/** A new client's redemption: it runs on the machine that holds the code, so it needs no profile and no Node of its own. */
const redeemPairing = (
  input: PairingRedeemEffectOptions,
): CliNodeEffect<PairingRedeemSaved> =>
  Effect.promise(() => import("@maiaos/sdk/node/effect")).pipe(
    Effect.flatMap((sdk) => sdk.redeemPairingToFileEffect(input)),
    Effect.provide(NodeFileSystem.layer),
    Effect.map((value): CliNodeResult<PairingRedeemSaved> => ({
      ok: true,
      value,
    })),
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.succeed<CliNodeResult<PairingRedeemSaved>>({
            error: redeemError(Cause.squash(cause)),
            ok: false,
          }),
    ),
  );

/**
 * Pairing a client to the Node: a person shows the pairings and previews, then
 * confirms a new code or a revocation, and the client redeems its code once.
 * The confirmation carries its command ID, so an unknown outcome names what to
 * reconcile.
 */
export const makePairingClient = (node: CliNodeOperations) => ({
  confirmPairing: (
    input: PairingConfirmParameters,
  ): CliNodeEffect<PairingConfirmResult> =>
    node.runValidatedNodeOperation(
      input,
      pairingConfirmParametersSchema,
      (client, parameters, options) =>
        client.confirmPairing(parameters, options),
      { commandId: input.commandId },
    ),
  previewPairing: (
    input: PairingPreviewParameters,
  ): CliNodeEffect<PairingPreviewResult> =>
    node.runValidatedNodeOperation(
      input,
      pairingPreviewParametersSchema,
      (client, parameters, options) =>
        client.previewPairing(parameters, options),
    ),
  redeemPairing,
  showPairings: (): CliNodeEffect<PairingShowResult> =>
    node.runNodeClientOperation((client, options) =>
      client.showPairings(options),
    ),
});

export type PairingCliDependencies = ReturnType<typeof makePairingClient>;
