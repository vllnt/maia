import type {
  LocalNodeRequestPayload,
  LocalNodeStatusResult,
} from "@maiaos/protocol";
import type { Effect } from "effect";

import type { AdminMonitorService } from "../../admin-monitor/index.js";
import type { AgentDefinitionResolver } from "../../agent/index.js";
import type { SkillsListService } from "../../agents/index.js";
import type { ApprovalService } from "../../approval/index.js";
import type { BrowserService } from "../../browser/index.js";
import type {
  ConnectionUsageService,
  GatewayModelsService,
  HarnessInstallerService,
  UpdateAvailability,
  VendorCliService,
} from "../../connection/index.js";
import type { DiscoveryServices } from "../../discovery/index.js";
import type {
  ExecutionCommandRunner,
  ExecutionFileReader,
  ExecutionSelection,
  ExecutionWorktreeGitAdapter,
} from "../../execution/index.js";
import type { GithubHostReader } from "../../github/host/index.js";
import type { PrChecksResource } from "../../github/index.js";
import type { CodeHostListing } from "../../github/listing/index.js";
import type { CodexRuntimeProbeService } from "../../harness/codex/index.js";
import type { ExecutorRegistry } from "../../harness/conversation/index.js";
import type { InstalledHarnessScannerService } from "../../harness/installed/index.js";
import type { PiManagedRuntimeService } from "../../harness/pi-managed/index.js";
import type {
  InvocationAttachmentContextResolver,
  InvocationAttachmentResolver,
} from "../../invocation-context/index.js";
import type { PortLeaseService } from "../../port-lease/index.js";
import type { ProviderPoolService } from "../../provider/index.js";
import type { ReachService } from "../../reach/index.js";
import type { RemoteNodeJobs } from "../../remote/registry/index.js";
import type { RoutinePrecheckService } from "../../routine/precheck/index.js";
import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import type { ProcessResourceManagerService } from "../../runtime/process/resource/contract/index.js";
import type { SecretStoreService } from "../../secret-store/index.js";
import type {
  HostAuthoritySetting,
  SessionRequestServices,
  SessionWorktreeService,
} from "../../session/index.js";
import type { SkillsSyncService } from "../../skills-sync/index.js";
import type { NodeDatabaseResource } from "../../storage/database/index.js";
import type { TeamWorkspaceBootstrapService } from "../../team-workspace/index.js";
import type { LiveTerminalRuntimeService } from "../../terminal/live/index.js";
import type {
  VoiceOrchestratorService,
  VoicePiRelayEffect,
} from "../../voice/index.js";

/** Every request the control dispatch serves; the Node API answers status and shutdown itself. */
export type LocalControlRequest = Exclude<
  LocalNodeRequestPayload,
  { readonly method: "node.shutdown" | "node.status" }
>;

/** What a control request carries besides its payload. */
export type LocalControlCommandContext = {
  readonly commandId: string;
  readonly invocationCredential?: Uint8Array;
};

export type ControlServices = {
  /** Worker approvals a person answers; absent where no worker raises them. */
  readonly approvals?: ApprovalService;
  /** Newest public vendor versions; absent where the Node reaches no registry. */
  readonly availability?: UpdateAvailability;
  readonly browser?: BrowserService;
  /** A Workspace's code host access, pull requests and issues through the host's `gh`, cached; absent in Nodes built without vendors. */
  readonly codeHostListing?: CodeHostListing;
  readonly codex: CodexRuntimeProbeService;
  readonly connectionUsage?: ConnectionUsageService;
  readonly database: NodeDatabaseResource;
  readonly definitions?: AgentDefinitionResolver["Service"];
  /** Native session stores; absent in Nodes built without discovery. */
  readonly discovery?: Omit<DiscoveryServices, "database">;
  readonly execution: ExecutionSelection["Service"];
  readonly executionCommand?: ExecutionCommandRunner["Service"];
  readonly executionFileReader?: ExecutionFileReader["Service"];
  readonly executionWorktree?: ExecutionWorktreeGitAdapter["Service"];
  readonly executors?: ExecutorRegistry;
  readonly gatewayModels?: GatewayModelsService;
  /** Reads pull requests through the host's own signed-in `gh` (D-461); absent in Nodes built without vendors. */
  readonly githubHost?: GithubHostReader;
  /** npm for installing and updating the vendor CLIs; absent in Nodes built without vendors. */
  readonly harnessInstaller?: HarnessInstallerService;
  readonly headroom?: Effect.Effect<void, NodeRuntimeError>;
  /** The Node's kill switch for host-authority Sessions; absent means disabled. */
  readonly hostAuthority?: HostAuthoritySetting;
  /** The host check a new Session passes, as an answer; a placement read carries it. */
  readonly hostPlacement?: SessionRequestServices["hostPlacement"];
  readonly installedHarnesses: InstalledHarnessScannerService;
  readonly invocationAttachment?: InvocationAttachmentResolver;
  readonly invocationAttachmentContext?: InvocationAttachmentContextResolver;
  readonly maiaVersion: string;
  readonly manager?: ProcessResourceManagerService;
  /** The host check a new turn passes; it refuses for memory alone. */
  readonly memoryHeadroom?: Effect.Effect<void, NodeRuntimeError>;
  readonly monitor: AdminMonitorService;
  readonly pi?: PiManagedRuntimeService;
  readonly portLeases?: PortLeaseService;
  /** What reads linked pull requests' checks for the Node's life; absent in Nodes built without vendors. */
  readonly prChecks?: PrChecksResource;
  readonly profile: string;
  readonly providerPools?: ProviderPoolService;
  /** The private-network reach of this Node (D-230); absent where the Node composes no listener. */
  readonly reach?: ReachService;
  /** Remote installs and removals this Node runs; absent where it runs none. */
  readonly remoteNodes?: RemoteNodeJobs;
  /** A routine's precheck over the contained script runner; absent where the Node runs no Project command. */
  readonly routinePrecheck?: RoutinePrecheckService;
  readonly runtimeDirectory: string;
  /** Gateway key custody; absent in Nodes built without a secret store. */
  readonly secrets?: SecretStoreService;
  readonly sessionWorktrees?: SessionWorktreeService;
  /** The pinned `skills` CLI listing; absent in Nodes built without vendors. */
  readonly skillsList?: SkillsListService;
  /** The digest-pinned skills set of each Workspace (X1); absent where the Node composes no skills folder. */
  readonly skillsSync?: SkillsSyncService;
  readonly stateDirectory?: string;
  readonly status?: Effect.Effect<LocalNodeStatusResult, NodeRuntimeError>;
  /** First-owner bootstrap; absent where the Node composes no bootstrap authority. */
  readonly teamWorkspace?: TeamWorkspaceBootstrapService;
  readonly terminal: LiveTerminalRuntimeService;
  /** The installed vendor CLIs; absent in Nodes built without vendors. */
  readonly vendorCli?: VendorCliService;
  readonly voiceOrchestrator?: VoiceOrchestratorService;
  readonly voicePiRelay?: VoicePiRelayEffect["Service"];
};
