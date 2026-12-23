import type { AdminMonitorService } from "../../admin-monitor/index.js";
import type { AgentDefinitionResolver } from "../../agent/index.js";
import type { SkillsListService } from "../../agents/index.js";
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
import type { InstalledHarnessScanner } from "../../harness/installed/index.js";
import type { PiManagedRuntimeService } from "../../harness/pi-managed/index.js";
import type { PortLeaseService } from "../../port-lease/index.js";
import type { RepositoryInspector } from "../../project-workspace/repository/index.js";
import type { ProviderPoolService } from "../../provider/index.js";
import type { ReachService } from "../../reach/index.js";
import type { RemoteNodeJobs } from "../../remote/registry/index.js";
import type { RoutinePrecheckService } from "../../routine/precheck/index.js";
import type { LocalCredentialResource } from "../../runtime/index.js";
import type { ProcessResourceManager } from "../../runtime/process/resource/index.js";
import type { SecretUseService } from "../../secret/index.js";
import type { SecretStoreService } from "../../secret-store/index.js";
import type { HostAuthoritySetting } from "../../session/host-authority/index.js";
import type { SessionWorktreeService } from "../../session/index.js";
import type { SessionCredentials } from "../../session-credential/index.js";
import type { SkillsSyncService } from "../../skills-sync/index.js";
import type { NodeDatabaseResource } from "../../storage/database/index.js";
import type { TeamWorkspaceBootstrapService } from "../../team-workspace/index.js";
import type { LiveTerminalRuntimeService } from "../../terminal/live/index.js";
import type { VoiceOrchestratorService } from "../../voice/index.js";
import type { Headrooms } from "../status/index.js";
import type { StatusInput } from "../status/index.js";

export type NodeApiResources = {
  readonly availability: UpdateAvailability;
  readonly browser?: BrowserService;
  readonly codeHostListing?: CodeHostListing;
  readonly codex: CodexRuntimeProbeService;
  readonly connectionUsage?: ConnectionUsageService;
  readonly database: NodeDatabaseResource;
  readonly discovery?: Omit<DiscoveryServices, "database">;
  readonly execution: ExecutionSelection["Service"];
  readonly executionCommand?: ExecutionCommandRunner["Service"];
  readonly executionFileReader?: ExecutionFileReader["Service"];
  readonly executionWorktree: ExecutionWorktreeGitAdapter["Service"];
  readonly executors: ExecutorRegistry;
  readonly gatewayModels?: GatewayModelsService;
  readonly githubHost?: GithubHostReader;
  readonly harnessInstaller: HarnessInstallerService;
  readonly headrooms: Headrooms;
  readonly input: NodeApiInput;
  readonly inspector: RepositoryInspector["Service"];
  readonly installedHarnesses: InstalledHarnessScanner["Service"];
  readonly manager: ProcessResourceManager["Service"];
  readonly monitor: AdminMonitorService;
  readonly pi: PiManagedRuntimeService;
  readonly portLeases: PortLeaseService;
  /** What reads linked pull requests' checks for the Node's life. */
  readonly prChecks?: PrChecksResource;
  readonly providerPools: ProviderPoolService;
  readonly reach: ReachService;
  readonly remoteNodes: RemoteNodeJobs;
  readonly routinePrecheck?: RoutinePrecheckService;
  readonly secret: LocalCredentialResource;
  readonly secrets: SecretStoreService;
  /** A Session's one-use secret references and the requests that use them. */
  readonly secretUse?: SecretUseService;
  readonly sessionCredentials: SessionCredentials;
  readonly sessionWorktrees: SessionWorktreeService;
  readonly skillsList: SkillsListService;
  readonly skillsSync: SkillsSyncService;
  readonly teamWorkspace: TeamWorkspaceBootstrapService;
  readonly terminal: LiveTerminalRuntimeService;
  readonly vendorCli: VendorCliService;
  readonly voiceOrchestrator: VoiceOrchestratorService;
};

/** What the request services read of the Node's start: its options, paths and lifecycle. */
export type NodeApiInput = StatusInput & {
  readonly options: {
    readonly definitions?: AgentDefinitionResolver["Service"];
    readonly hostAuthority?: HostAuthoritySetting;
    readonly version?: string;
  };
  readonly paths: {
    readonly profile: string;
    readonly runtimeDirectory: string;
    readonly stateDirectory: string;
  };
};
