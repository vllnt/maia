import type { TurnSendResult } from "@maiaos/protocol";
import type {
  VoiceManagedTurnConfirmParameters,
  VoiceManagedTurnPreviewParameters,
  VoiceManagedTurnPreviewResult,
} from "@maiaos/protocol/voice-orchestrator";

import { fromPromiseRequester, toPromiseClient } from "../request/effect.js";
import type {
  LocalNodeRequester,
  LocalNodeRequestOptions,
} from "../request/index.js";

import { makeVoiceManagedTurnOperations } from "./effect.js";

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

export const makeVoiceManagedTurnClient = (
  request: LocalNodeRequester,
): VoiceManagedTurnClient =>
  toPromiseClient<VoiceManagedTurnClient>(
    makeVoiceManagedTurnOperations(fromPromiseRequester(request)),
  );
