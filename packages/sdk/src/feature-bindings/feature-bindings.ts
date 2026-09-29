import type {
  MaiaFeatureOperationMethod,
  MaiaRegisteredFeatureOperation,
} from "@maiaos/protocol/feature-registry";

import type { LocalNodeClient } from "../client/index.js";
import type { VoiceOrchestratorClient } from "../voice/index.js";

type RegisteredFeatureSdkBinding = {
  [TOperation in MaiaRegisteredFeatureOperation as TOperation["method"]]: {
    readonly client: TOperation["sdk"]["client"];
    readonly method: TOperation["method"];
    readonly operation: TOperation["sdk"]["operation"];
  };
}[MaiaFeatureOperationMethod];

export const SDK_FEATURE_BINDINGS = [
  {
    client: "voice-orchestrator",
    method: "voice.orchestrator.context.show",
    operation: "showVoiceOrchestratorContext",
  },
  {
    client: "voice-orchestrator",
    method: "voice.orchestrator.tool.call",
    operation: "callVoiceOrchestratorTool",
  },
  {
    client: "local-node",
    method: "voice.pi.relay.preview",
    operation: "previewVoiceToPi",
  },
  {
    client: "local-node",
    method: "voice.pi.relay",
    operation: "relayVoiceToPi",
  },
  {
    client: "local-node",
    method: "voice.pi.relay.reconcile",
    operation: "reconcileVoiceToPi",
  },
  {
    client: "local-node",
    method: "voice.managed-turn.preview",
    operation: "previewVoiceManagedTurn",
  },
  {
    client: "local-node",
    method: "voice.managed-turn.confirm",
    operation: "confirmVoiceManagedTurn",
  },
  {
    client: "local-node",
    method: "container.list",
    operation: "listContainers",
  },
  {
    client: "local-node",
    method: "container.show",
    operation: "showContainer",
  },
  {
    client: "local-node",
    method: "session.list",
    operation: "listSessions",
  },
  {
    client: "local-node",
    method: "session.show",
    operation: "showSession",
  },
] as const satisfies readonly RegisteredFeatureSdkBinding[];

type BindingOperationExists<TBinding extends RegisteredFeatureSdkBinding> =
  TBinding extends {
    readonly client: "local-node";
    readonly operation: infer TOperation;
  }
    ? TOperation extends keyof LocalNodeClient
      ? true
      : false
    : TBinding extends {
          readonly client: "voice-orchestrator";
          readonly operation: infer TOperation;
        }
      ? TOperation extends keyof VoiceOrchestratorClient
        ? true
        : false
      : false;

type InvalidFeatureSdkBinding =
  RegisteredFeatureSdkBinding extends infer TBinding
    ? TBinding extends RegisteredFeatureSdkBinding
      ? BindingOperationExists<TBinding> extends true
        ? never
        : TBinding["method"]
      : never
    : never;
type BoundFeatureMethod = (typeof SDK_FEATURE_BINDINGS)[number]["method"];

export const SDK_FEATURE_BINDINGS_ARE_VALID: [
  InvalidFeatureSdkBinding,
] extends [never]
  ? true
  : never = true;
export const SDK_FEATURE_BINDINGS_ARE_EXHAUSTIVE: Exclude<
  MaiaFeatureOperationMethod,
  BoundFeatureMethod
> extends never
  ? true
  : never = true;
