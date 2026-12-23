import type { TurnSendResult } from "@maiaos/protocol";
import type {
  VoiceManagedTurnConfirmParameters,
  VoiceManagedTurnPreviewParameters,
  VoiceManagedTurnPreviewResult,
} from "@maiaos/protocol/voice-orchestrator";

import type { LocalNodeRequestOptions } from "../../request/index.js";

export type VoiceManagedTurnClient = {
  readonly confirmVoiceManagedTurn: (
    parameters: VoiceManagedTurnConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<TurnSendResult>;
  readonly previewVoiceManagedTurn: (
    parameters: VoiceManagedTurnPreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<VoiceManagedTurnPreviewResult>;
};
