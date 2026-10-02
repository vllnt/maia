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
  {
    client: "local-node",
    method: "session.create",
    operation: "createSession",
  },
  {
    client: "local-node",
    method: "session.start",
    operation: "startSession",
  },
  {
    client: "local-node",
    method: "session.stop",
    operation: "stopSession",
  },
  {
    client: "local-node",
    method: "session.resume",
    operation: "resumeSession",
  },
  {
    client: "local-node",
    method: "session.archive",
    operation: "archiveSession",
  },
  {
    client: "local-node",
    method: "session.diff",
    operation: "diffSession",
  },
  {
    client: "local-node",
    method: "session.observe",
    operation: "observeSessions",
  },
  {
    client: "local-node",
    method: "session.events.list",
    operation: "listSessionEvents",
  },
  {
    client: "local-node",
    method: "turn.send",
    operation: "sendTurn",
  },
  {
    client: "local-node",
    method: "turn.wait",
    operation: "waitTurns",
  },
  {
    client: "local-node",
    method: "turn.show",
    operation: "showTurn",
  },
  {
    client: "local-node",
    method: "turn.interrupt",
    operation: "interruptTurn",
  },
  {
    client: "local-node",
    method: "receipt.get",
    operation: "getReceipt",
  },
  {
    client: "local-node",
    method: "receipt.list",
    operation: "listReceipts",
  },
  {
    client: "local-node",
    method: "project.list",
    operation: "listProjects",
  },
  {
    client: "local-node",
    method: "project.show",
    operation: "showProject",
  },
  {
    client: "local-node",
    method: "project.register",
    operation: "registerProject",
  },
  {
    client: "local-node",
    method: "project.create.preview",
    operation: "previewProjectCreate",
  },
  {
    client: "local-node",
    method: "project.create.confirm",
    operation: "confirmProjectCreate",
  },
  {
    client: "local-node",
    method: "workspace.context.show",
    operation: "showWorkspaceContext",
  },
  {
    client: "local-node",
    method: "workspace.list",
    operation: "listWorkspaces",
  },
  {
    client: "local-node",
    method: "workspace.show",
    operation: "showWorkspace",
  },
  {
    client: "local-node",
    method: "workspace.select",
    operation: "selectWorkspace",
  },
  {
    client: "local-node",
    method: "connection.detect",
    operation: "detectConnections",
  },
  {
    client: "local-node",
    method: "connection.system.preview",
    operation: "previewSystemConnections",
  },
  {
    client: "local-node",
    method: "connection.system.confirm",
    operation: "confirmSystemConnections",
  },
  {
    client: "local-node",
    method: "connection.list",
    operation: "listConnections",
  },
  {
    client: "local-node",
    method: "connection.usage.show",
    operation: "showConnectionUsage",
  },
  {
    client: "local-node",
    method: "node.remote.list",
    operation: "listRemoteNodes",
  },
  {
    client: "local-node",
    method: "interaction.list",
    operation: "listInteractions",
  },
  {
    client: "local-node",
    method: "interaction.show",
    operation: "showInteraction",
  },
  {
    client: "local-node",
    method: "interaction.respond",
    operation: "respondToInteraction",
  },
  {
    client: "local-node",
    method: "interaction.cancel",
    operation: "cancelInteraction",
  },
  {
    client: "local-node",
    method: "approval.list",
    operation: "listApprovals",
  },
  {
    client: "local-node",
    method: "approval.show",
    operation: "showApproval",
  },
  {
    client: "local-node",
    method: "approval.respond",
    operation: "respondToApproval",
  },
  {
    client: "local-node",
    method: "run.list",
    operation: "listOrchestrationRuns",
  },
  {
    client: "local-node",
    method: "run.show",
    operation: "showOrchestrationRun",
  },
  {
    client: "local-node",
    method: "run.task.list",
    operation: "listOrchestrationTasks",
  },
  {
    client: "local-node",
    method: "run.task.show",
    operation: "showOrchestrationTask",
  },
  {
    client: "local-node",
    method: "run.dispatch.show",
    operation: "showOrchestrationDispatch",
  },
  {
    client: "local-node",
    method: "presentation.catalog.show",
    operation: "showPresentationCatalog",
  },
  {
    client: "local-node",
    method: "presentation.workspace-directory.show",
    operation: "showWorkspaceDirectory",
  },
  {
    client: "local-node",
    method: "presentation.project-list.show",
    operation: "showProjectList",
  },
  {
    client: "local-node",
    method: "presentation.session-list.show",
    operation: "showSessionList",
  },
  {
    client: "local-node",
    method: "terminal.create",
    operation: "createTerminal",
  },
  {
    client: "local-node",
    method: "terminal.list",
    operation: "listTerminals",
  },
  {
    client: "local-node",
    method: "terminal.show",
    operation: "showTerminal",
  },
  {
    client: "local-node",
    method: "terminal.events.list",
    operation: "listTerminalEvents",
  },
  {
    client: "local-node",
    method: "terminal.read",
    operation: "readTerminal",
  },
  {
    client: "local-node",
    method: "terminal.controller.request",
    operation: "requestTerminalController",
  },
  {
    client: "local-node",
    method: "terminal.controller.request.show",
    operation: "showTerminalControllerRequest",
  },
  {
    client: "local-node",
    method: "terminal.controller.acquire",
    operation: "acquireTerminalController",
  },
  {
    client: "local-node",
    method: "terminal.controller.release",
    operation: "releaseTerminalController",
  },
  {
    client: "local-node",
    method: "terminal.input.write",
    operation: "writeTerminalInput",
  },
  {
    client: "local-node",
    method: "terminal.session.resize",
    operation: "resizeTerminal",
  },
  {
    client: "local-node",
    method: "terminal.session.signal",
    operation: "signalTerminal",
  },
  {
    client: "local-node",
    method: "terminal.session.close",
    operation: "closeTerminal",
  },
  {
    client: "local-node",
    method: "discovery.sessions.list",
    operation: "listDiscoveredSessions",
  },
  {
    client: "local-node",
    method: "session.adopt.preview",
    operation: "previewSessionAdopt",
  },
  {
    client: "local-node",
    method: "session.adopt.confirm",
    operation: "confirmSessionAdopt",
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
