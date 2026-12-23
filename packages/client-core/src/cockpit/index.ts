export {
  type CockpitClient,
  type CockpitErrorReason,
  type CockpitOperation,
  type ReadAdmissionService,
} from "./client/index.js";
export {
  COCKPIT_CLIENT_METHODS,
  COCKPIT_OPERATIONS,
  CockpitError,
  CONFIRMATION_DEADLINE_MILLISECONDS,
  confirmMutation,
  mutate,
  PLATFORM_DENIED,
  read,
  ReadAdmission,
  REQUEST_DEADLINE_MILLISECONDS,
} from "./client/index.js";
export {
  type Cockpit,
  type CockpitDependencies,
  type CockpitState,
  type LifecycleAction,
  type LifecycleRequest,
  type LifecycleResult,
} from "./controller/index.js";
export { makeCockpit, OBSERVE_CAP } from "./controller/index.js";
export {
  type ConnectionSummary,
  type CreationDispatch,
  type CreationDraft,
  type CreationItem,
  type CreationOutcome,
  type CreationPreview,
  type CreationReport,
  type CreationStage,
  type ExecutionWorkspace,
  type ExecutorConnection,
  type ExecutorDetection,
  type ExecutorKind,
  type ExecutorReadiness,
  type ExecutorStatus,
  type LineRefusal,
  type SessionCreation,
} from "./creation/index.js";
export {
  acceptsModel,
  connectionsFor,
  DEFAULT_EXECUTOR,
  detectExecutors,
  EXECUTOR_KINDS,
  executorLabel,
  executorStatuses,
  listCreationConnections,
  listExecutionWorkspaces,
  makeSessionCreation,
  MAX_CREATION_BATCH,
  MAX_TASK_BYTES,
  previewCreation,
  previewDigest,
} from "./creation/index.js";
export {
  type NodeCockpitState,
  type RemoteNodeSummary,
} from "./multi-node/index.js";
export {
  ALL_NODES,
  combineCockpits,
  readRemoteNodes,
} from "./multi-node/index.js";
export { type NodeHolding, type RouteKind } from "./multi-node/index.js";
export { holderAmong, nodeIdOf, NodeRouteError } from "./multi-node/index.js";
export {
  type Adoptability,
  type Adoption,
  type AdoptionChoice,
  type CliDetection,
  type DiscoveredRow,
  type DiscoveryView,
  type Onboarding,
  type OnboardingState,
  type Pending,
  type ProposedProject,
  type Registration,
  type VendorAccount,
  type VendorSignIn,
} from "./onboarding/index.js";
export {
  firstSessionReady,
  isConfirmableAdoption,
  makeOnboarding,
  MAX_ADOPTION_BATCH,
  MAX_REGISTRATION_BATCH,
  projectAccounts,
  projectDiscovery,
} from "./onboarding/index.js";
export {
  type AttentionItem,
  type AttentionReason,
  type SessionRuntime,
} from "./portfolio/index.js";
export {
  attentionLabel,
  deriveAttention,
  MAX_ATTENTION_ITEMS,
} from "./portfolio/index.js";
export {
  type IndexedProject,
  type IndexedWorkspace,
  type PortfolioCut,
  type PortfolioIndex,
  type PortfolioLimits,
} from "./portfolio/index.js";
export {
  applyAttention,
  applySessions,
  DEFAULT_PORTFOLIO_LIMITS,
  emptyPortfolioIndex,
  loadPortfolioIndex,
} from "./portfolio/index.js";
export {
  type CommandAvailability,
  type LauncherResult,
} from "./projections/index.js";
export { MAX_LAUNCHER_RESULTS, searchLauncher } from "./projections/index.js";
export {
  type CockpitOverview,
  type OverviewGroup,
  type OverviewGroupId,
  type OverviewInput,
  type OverviewRow,
} from "./projections/index.js";
export { type SessionStatusInput } from "./projections/index.js";
export {
  finishedTurn,
  isWorking,
  OVERVIEW_PREVIEW_ROWS,
  projectOverview,
  sessionStateLabel,
  sessionStatusLabel,
} from "./projections/index.js";
export {
  type CockpitScope,
  type PortfolioListAction,
  type PortfolioListPage,
  type PortfolioListState,
  type PortfolioRow,
  type SessionState,
} from "./projections/index.js";
export {
  filterPortfolioRows,
  initialPortfolioList,
  PORTFOLIO_LIST_PAGE_SIZE,
  projectPortfolioList,
  reducePortfolioList,
  runtimeStatus,
} from "./projections/index.js";
export { type TriageSelection } from "./projections/index.js";
export {
  emptySelection,
  moveSelection,
  reconcileSelection,
  selectId,
} from "./projections/index.js";
