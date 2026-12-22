import type {
  TurnSteerConfirmParameters,
  TurnSteerConfirmResult,
  TurnSteerPreviewParameters,
  TurnSteerPreviewResult,
} from "@maiaos/protocol";

import type { LocalNodeRequestOptions } from "../../request/index.js";

/**
 * Steering a Session's running turn with new input, as a preview a person
 * confirms. The preview answers for the command, turn, revision and input the
 * request named; the steer's receipt names its command and the turn that
 * took the input.
 */
export type TurnSteerClient = {
  /** Steers the running turn the preview sealed, on the path the preview named. */
  readonly confirmTurnSteer: (
    parameters: TurnSteerConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<TurnSteerConfirmResult>;
  /** What steering the running turn would do, and the path it takes. Nothing changes yet. */
  readonly previewTurnSteer: (
    parameters: TurnSteerPreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<TurnSteerPreviewResult>;
};
