import type {
  PairingConfirmParameters,
  PairingConfirmResult,
  PairingPreviewParameters,
  PairingPreviewResult,
  PairingRedeemParameters,
  PairingRedeemResult,
  PairingShowResult,
} from "@maiaos/protocol";

import type { LocalNodeRequestOptions } from "../request/index.js";

export type PairingClient = {
  readonly confirmPairing: (
    parameters: PairingConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<PairingConfirmResult>;
  readonly previewPairing: (
    parameters: PairingPreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<PairingPreviewResult>;
  readonly redeemPairing: (
    parameters: PairingRedeemParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<PairingRedeemResult>;
  readonly showPairings: (
    options: LocalNodeRequestOptions,
  ) => Promise<PairingShowResult>;
};
