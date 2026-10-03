import type { MaiaRegisteredFeatureOperation } from "@maiaos/protocol/feature-registry";

import type { LocalNodeClient } from "../client/index.js";
import type { VoiceOrchestratorClient } from "../voice/index.js";

type FeatureSdkClient<TClient> = TClient extends "local-node"
  ? LocalNodeClient
  : TClient extends "voice-orchestrator"
    ? VoiceOrchestratorClient
    : Record<never, never>;

/**
 * The registered operations whose descriptor names an SDK operation its
 * client does not have. The protocol registry holds the binding list; the
 * SDK checks it instead of repeating it.
 */
type UnboundFeatureOperation =
  MaiaRegisteredFeatureOperation extends infer TOperation
    ? TOperation extends MaiaRegisteredFeatureOperation
      ? TOperation["sdk"]["operation"] extends keyof FeatureSdkClient<
          TOperation["sdk"]["client"]
        >
        ? never
        : TOperation["method"]
      : never
    : never;

/** Every registry operation's SDK binding names an operation of its client. */
export const SDK_FEATURE_BINDINGS_ARE_VALID: [UnboundFeatureOperation] extends [
  never,
]
  ? true
  : never = true;
