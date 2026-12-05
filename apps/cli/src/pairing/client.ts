import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import {
  type PairingConfirmParameters,
  pairingConfirmParametersSchema,
  type PairingConfirmResult,
  type PairingPreviewParameters,
  pairingPreviewParametersSchema,
  type PairingPreviewResult,
  type PairingShowResult,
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
import { pairingErrorOf } from "../paired-node/index.js";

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
            error: pairingErrorOf(Cause.squash(cause)),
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
