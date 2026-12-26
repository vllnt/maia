import { Buffer } from "node:buffer";
import console from "node:console";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import process from "node:process";

import { isDirectRun, repositoryRoot } from "../../dev/environment.mjs";

/**
 * v3: CLI usages come from the command tree's feature fragments; the CLI's
 * typed tree test owns the usage counts and the grammar digest.
 * v4: surface parity (D-354). The report gains `notices` and `warnings`, and
 * its inventory one `operations` row per registry operation.
 */
export const REGISTRY_PARITY_SCHEMA_VERSION = "maia.registry-parity/v4";
export const MAXIMUM_SOURCE_BYTES = 256 * 1024;
export const MAXIMUM_SCAN_FILE_BYTES = 256 * 1024;
const MAXIMUM_AREA_README_BYTES = 2 * 1024 * 1024;
export const MAXIMUM_SCAN_FILES = 12_000;
/** The scanned sources passed 32 MiB in November 2026 (D-369); the per-file bound still stops one runaway file. */
const MAXIMUM_SCAN_TOTAL_BYTES = 64 * 1024 * 1024;
const MAXIMUM_OUTPUT_BYTES = 64 * 1024;
/** The inventory holds each usage twice: in its case and beside its operation. */
const MAXIMUM_INVENTORY_OUTPUT_BYTES = 512 * 1024;
const MAXIMUM_ARGV = 1;
export const MAXIMUM_FLAG_BYTES = 16;

const CLASSIFICATIONS = [
  "callable_foundation",
  "callable_source_candidate_release_disabled",
  "desktop_lifecycle_owner_only",
  "internal_test_only_source_candidate_release_disabled",
  "unavailable_protocol_only",
];

const SOURCE_PATHS = {
  browserContract: "packages/protocol/src/browser/contract.ts",
  compactAggregate: "apps/cli/src/orchestration/output/compact-aggregate.ts",
  compactReceipt: "apps/cli/src/command-receipt/compact-list.ts",
  compactRunList: "apps/cli/src/orchestration/output/compact-run-list.ts",
  compactStatus: "apps/cli/src/status/output/compact.ts",
  compactTerminal: "apps/cli/src/terminal/output/compact-list.ts",
  contract: "packages/protocol/src/local-node/contract.ts",
  desktopBridge: "apps/desktop/src-tauri/src/node/node_methods.rs",
  githubContract: "packages/protocol/src/github/contract.ts",
  inventory: "apps/cli/src/testing/node-operation-registry.ts",
  mcpServersContract: "packages/protocol/src/mcp-servers/contract.ts",
  mergeContract: "packages/protocol/src/github/merge/contract.ts",
  methods: "packages/protocol/src/local-node/node-api/methods.ts",
  nodeFeatureHandlers:
    "services/node/src/application/handlers/feature-handlers.ts",
  nodeSnapshotContract: "packages/protocol/src/node-snapshot/contract.ts",
  projectLinksContract: "packages/protocol/src/project-links/contract.ts",
  projectWorkspaceContract:
    "packages/protocol/src/project-workspace/contract.ts",
  sessionBackgroundContract:
    "packages/protocol/src/session/background/contract.ts",
  sessionTriageContract: "packages/protocol/src/session/triage/contract.ts",
  shipContract: "packages/protocol/src/session/ship/contract.ts",
  surfaceGaps: "packages/protocol/src/feature/testing/surface-gaps.ts",
  voicePolicy: "packages/protocol/src/voice/policy/policy.ts",
};

/**
 * The CLI source root; each feature's fragment is its `tree/tree.ts`, and a
 * fragment too long for one file keeps rows in slice files under `tree/tree/`.
 */
const TREE_SOURCE_DIRECTORY = "apps/cli/src";
/** The fragment of the CLI's local commands, beside the tree itself. */
const LOCAL_TREE_SOURCE = "apps/cli/src/command-tree/tree/local.ts";
/** The operations the web app calls, names or proposes, which its own map script writes. */
export const WEB_PLACEMENTS_SOURCE =
  "apps/web/src/surface/placements.generated.json";

/** The protocol source root, whose scopes may keep one file per operation. */
const PROTOCOL_SOURCE_DIRECTORY = "packages/protocol/src";

/** Every compile-time feature descriptor source of the protocol registry. */
export const FEATURE_SOURCE_PATHS = [
  "packages/protocol/src/voice/feature.ts",
  "packages/protocol/src/container/portfolio-feature.ts",
  "packages/protocol/src/session/feature.ts",
  "packages/protocol/src/command-receipt/feature.ts",
  "packages/protocol/src/project-workspace/feature.ts",
  "packages/protocol/src/connection/feature.ts",
  "packages/protocol/src/interaction/feature.ts",
  "packages/protocol/src/approval/feature.ts",
  "packages/protocol/src/orchestration/feature.ts",
  "packages/protocol/src/presentation/feature.ts",
  "packages/protocol/src/terminal/feature.ts",
  "packages/protocol/src/discovery/feature.ts",
  "packages/protocol/src/remote-node/feature.ts",
  "packages/protocol/src/feature/node-status.ts",
  "packages/protocol/src/session-guard/feature.ts",
  "packages/protocol/src/port-lease/feature.ts",
  "packages/protocol/src/run-ledger/feature.ts",
  "packages/protocol/src/reference/feature.ts",
  "packages/protocol/src/migration/feature.ts",
  "packages/protocol/src/routine/feature.ts",
  "packages/protocol/src/team-workspace/feature.ts",
  "packages/protocol/src/agents/feature.ts",
  "packages/protocol/src/event/feature.ts",
  "packages/protocol/src/webhooks/feature.ts",
  "packages/protocol/src/mcp-servers/feature.ts",
  "packages/protocol/src/editor/feature.ts",
  "packages/protocol/src/project-links/feature.ts",
  "packages/protocol/src/reach/feature.ts",
  "packages/protocol/src/pairing/feature.ts",
  "packages/protocol/src/principal/feature.ts",
  "packages/protocol/src/execution/feature.ts",
  "packages/protocol/src/harness/install/feature.ts",
  "packages/protocol/src/harness/installed/feature.ts",
  "packages/protocol/src/runtime/feature.ts",
  "packages/protocol/src/hold/feature.ts",
  "packages/protocol/src/integration-authorization/feature.ts",
  "packages/protocol/src/invocation-context/feature.ts",
  "packages/protocol/src/provider/feature.ts",
  "packages/protocol/src/github/feature.ts",
  "packages/protocol/src/board/feature.ts",
  "packages/protocol/src/goal/feature.ts",
  "packages/protocol/src/inbox/feature.ts",
  "packages/protocol/src/secret/feature.ts",
  "packages/protocol/src/node-snapshot/feature.ts",
  "packages/protocol/src/node-update/feature.ts",
  "packages/protocol/src/skills-sync/feature.ts",
  "packages/protocol/src/session-command/feature.ts",
  "packages/protocol/src/project-page/feature.ts",
  "packages/protocol/src/session-tool/feature.ts",
  "packages/protocol/src/browser/feature.ts",
  "packages/protocol/src/source-control/feature.ts",
  "packages/protocol/src/trigger/feature.ts",
  "packages/protocol/src/tool-rules/feature.ts",
];

/** The SDK source root, whose client types the parity check discovers. */
const SDK_SOURCE_DIRECTORY = "packages/sdk/src";
/** The SDK type that maps each protocol `sdk.client` to its client. */
const SDK_FEATURE_BINDINGS_SOURCE =
  "packages/sdk/src/feature-bindings/feature-bindings.ts";
/** The deepest folder level below a source root that the walk reads. */
const MAXIMUM_SOURCE_DEPTH = 8;

/**
 * Every production TypeScript module under a source root: no tests, specs
 * or `testing/` helpers, sorted by path.
 * @param {string} root
 * @param {string} directory
 * @returns {ReadonlyArray<string>}
 */
const listProductionSources = (root, directory) => {
  /** @param {string} relative @param {number} depth @returns {ReadonlyArray<string>} */
  const walk = (relative, depth) => {
    if (depth > MAXIMUM_SOURCE_DEPTH) return [];
    try {
      return readdirSync(absolutePath(root, relative), {
        withFileTypes: true,
      }).flatMap((entry) => {
        const child = `${relative}/${entry.name}`;
        if (entry.isDirectory())
          return entry.name === "testing" ? [] : walk(child, depth + 1);
        return entry.isFile() &&
          entry.name.endsWith(".ts") &&
          !entry.name.endsWith(".d.ts") &&
          !entry.name.endsWith(".spec.ts") &&
          !entry.name.endsWith(".test.ts")
          ? [child]
          : [];
      });
    } catch {
      return [];
    }
  };
  return walk(directory, 0).toSorted();
};

/**
 * Every one-file-per-operation descriptor source: each production module
 * under a protocol scope's `operations/` folder but its indexes. The
 * scope's `feature.ts` must list each one; see
 * `inspectOperationRegistration`.
 * @param {string} root
 * @returns {ReadonlyArray<string>}
 */
export const listOperationSourcePaths = (root) =>
  listProductionSources(root, PROTOCOL_SOURCE_DIRECTORY).filter(
    (path) => path.includes("/operations/") && !path.endsWith("/index.ts"),
  );

/**
 * Every production SDK module: the modules that declare the client types.
 * @param {string} root
 * @returns {ReadonlyArray<string>}
 */
export const listSdkSourcePaths = (root) =>
  listProductionSources(root, SDK_SOURCE_DIRECTORY);

const EXPECTED_COMPACT_FILES = [
  SOURCE_PATHS.compactReceipt,
  SOURCE_PATHS.compactAggregate,
  SOURCE_PATHS.compactRunList,
  SOURCE_PATHS.compactStatus,
  SOURCE_PATHS.compactTerminal,
];

const COMPACT_EXPORTS = {
  [SOURCE_PATHS.compactAggregate]: [
    "projectDispatchSettleResult",
    "projectInboxAckResult",
    "projectQuestionCancelResult",
    "projectQuestionOpenResult",
    "projectQuestionReplyResult",
    "projectRunCreateResult",
    "projectRunShowResult",
  ],
  [SOURCE_PATHS.compactReceipt]: ["projectReceiptListResult"],
  [SOURCE_PATHS.compactRunList]: ["projectRunListResult"],
  [SOURCE_PATHS.compactStatus]: ["projectStatusResult"],
  [SOURCE_PATHS.compactTerminal]: [
    "projectTerminalEventsResult",
    "projectTerminalListResult",
    "projectTerminalReadResult",
    "projectTerminalShowResult",
  ],
};

const COMPACT_METHODS = new Set([
  "node.status",
  "receipt.list",
  "run.create",
  "run.dispatch.settle-terminal",
  "run.inbox.ack",
  "run.list",
  "run.question.cancel",
  "run.question.open",
  "run.question.reply",
  "run.show",
  "terminal.events.list",
  "terminal.list",
  "terminal.read",
  "terminal.show",
]);

const PERSIST_BEFORE_EXTERNAL = new Set([
  "session.start",
  "turn.interrupt",
  "turn.send",
  "voice.pi.relay",
]);

const MUTATION_WITHOUT_COMMAND_ID = new Set([
  "node.shutdown",
  "terminal.controller.renew",
  "terminal.mutation.reconcile",
  "terminal.observer.attach",
  "terminal.observer.detach",
  "terminal.observer.resync",
  "terminal.session.delete",
  "terminal.session.restart",
]);

const SCAN_ROOTS = [
  ".github",
  "apps",
  "extensions",
  "packages",
  "scripts",
  "services",
];
const SCAN_EXTENSIONS = new Set([
  ".js",
  ".json",
  ".md",
  ".mjs",
  ".ts",
  ".tsx",
  ".txt",
  ".yaml",
  ".yml",
]);
const SKIP_DIRECTORY_NAMES = new Set([
  ".artifacts",
  ".cache",
  ".expo",
  ".git",
  ".next",
  // The web dev server's build folder (`pnpm --filter @maiaos/web dev`).
  ".next-dev",
  ".test-dist",
  ".turbo",
  "coverage",
  "dist",
  "node_modules",
  // Next's default folder for a static export (D-378); no tracked folder has this name.
  "out",
  "playwright-report",
  "target",
  "test-results",
]);
/** The native projects `expo prebuild` generates for the iOS shell; never tracked. */
const SKIP_DIRECTORY_RELATIVE = new Set([
  "apps/client/android",
  "apps/client/ios",
]);
const AREA_README_RELATIVE = new Set([
  "apps/README.md",
  "packages/README.md",
  "services/README.md",
]);
const SCAN_SKIP_RELATIVE = new Set([
  "scripts/quality/registry/registry-parity.mjs",
  "scripts/quality/registry/registry-parity.test.mjs",
]);
const STALE_SNAPSHOT_PATTERNS = [
  /8f889d9e/u,
  /CANONICAL_HELP_USAGE_COUNT\s*=\s*42\b/u,
  /HELP_USAGE\.length\s*(?:===|,)\s*42\b/u,
  /exactly 42 canonical usage/iu,
  /freeze(?:s)? 42 help/iu,
  /keeps exactly 42\b/iu,
  /42-row (?:classified |help )?snapshot/iu,
];
const LIVE_MAIA_PATTERN = /@maia\/[A-Za-z]/u;
const USAGE_COMMAND = "Usage: registry-parity.mjs [--inventory]";

/**
 * @typedef {Readonly<{
 *   availability: "implemented" | "source_implemented_candidate";
 *   family: string;
 *   usage: string;
 * }>} HelpUsageRow
 */

/**
 * @typedef {Readonly<{
 *   classification: string;
 *   method: string;
 *   sdkOperation: string | false;
 *   usage: string | false;
 * }>} InventoryRow
 */

/**
 * @typedef {Readonly<{
 *   action: string;
 *   method: string;
 *   releaseQualified: boolean;
 *   sdkOperation: string;
 * }>} VoiceToolBinding
 */

/**
 * @typedef {Readonly<{
 *   agentAccess: string;
 *   cli: boolean;
 *   commandId: boolean;
 *   coordinator: boolean;
 *   desktop: string | false;
 *   loopbackOnly: boolean;
 *   method: string;
 *   mobile: string | false;
 *   nodeHandler: string;
 *   paired: boolean;
 *   personConfirms: boolean;
 *   releaseQualified: boolean;
 *   revisionGuard: boolean;
 *   risk: string;
 *   sdkClient: string | false;
 *   sdkOperation: string | false;
 *   sessionTool: boolean;
 *   voice: boolean;
 * }>} FeatureOperation
 */

/**
 * @typedef {Readonly<{
 *   method: string;
 *   risk: string;
 * }>} DesktopMethod
 */

/** A row of `MAIA_AGENT_TOOL_GAPS`: why a person's operation has no Session tool. @typedef {Readonly<{ kind: string; method: string }>} AgentToolGap */

/** A row of `MAIA_SURFACE_GAPS`: why a surface lacks the operation. @typedef {Readonly<{ ask: string | false; method: string; reason: string }>} SurfaceGap */

/** A kind of gap: its owner and the decision that keeps it or the UTC day of its next review. @typedef {Readonly<{ decision: string | false; kind: string; owner: string; review: string | false }>} GapKindPolicy */

/**
 * One registry operation on every surface, the row the web's own map test reads.
 * @typedef {Readonly<{
 *   ask: string | false;
 *   cliUsages: ReadonlyArray<string>;
 *   loopbackOnly: boolean;
 *   operationId: string;
 *   paired: boolean;
 *   reason: string | false;
 *   sdkMethod: string | false;
 * }>} SurfaceOperationRow
 */

/**
 * The web placements file: absent before the web half lands, unreadable, or
 * the operations the web calls.
 * @typedef {"absent" | "invalid" | Readonly<{ live: ReadonlyArray<string> }>} WebPlacements
 */

/**
 * @typedef {Readonly<{
 *   classification: string;
 *   helpAvailability: "implemented" | "omitted" | "source_implemented_candidate";
 *   helpFamily: string | false;
 *   helpUsage: string | false;
 *   kind: "mutation" | "read";
 *   method: string | false;
 *   presentation: Readonly<{
 *     cli: "compact" | "lossless" | "not_in_cli";
 *     sdk: "lossless" | "not_exposed";
 *   }>;
 *   recovery:
 *     | "cursor_replay"
 *     | "none"
 *     | "outcome_unknown_receipt_replay"
 *     | "receipt_replay"
 *     | "receipt_replay_and_revision_guard"
 *     | "unavailable";
 *   releaseStatus:
 *     | "desktop_lifecycle_owner_only"
 *     | "help_implemented_not_agents_implemented"
 *     | "help_only"
 *     | "internal_test_authority_hidden"
 *     | "source_implemented_candidate"
 *     | "unavailable_protocol_only";
 *   sdkOperation: string | false;
 * }>} RegistryParityCase
 */

/**
 * @typedef {Readonly<{
 *   cases: ReadonlyArray<RegistryParityCase>;
 *   findingCount: number;
 *   findings: ReadonlyArray<string>;
 *   helpCandidateCount: number;
 *   helpFamilyCount: number;
 *   helpImplementedCount: number;
 *   helpImplementedIsAgentsImplemented: false;
 *   helpUsageCount: number;
 *   notices: ReadonlyArray<string>;
 *   ok: boolean;
 *   operations: ReadonlyArray<SurfaceOperationRow>;
 *   schemaVersion: string;
 *   turnInterruptPublic: boolean;
 *   turnOmittedFromHelp: boolean;
 *   voiceToolActions: ReadonlyArray<string>;
 *   warnings: ReadonlyArray<string>;
 *   winClaim: false;
 * }>} RegistryParityReport
 */

/**
 * @typedef {Readonly<{
 *   compactFiles: ReadonlyArray<string>;
 *   files: number;
 *   findings: ReadonlyArray<string>;
 *   snapshotFindings: ReadonlyArray<string>;
 *   totalBytes: number;
 * }>} ScanState
 */

/**
 * @typedef {Readonly<{
 *   content: string | false;
 *   finding: string | false;
 * }>} RequiredSource
 */

/** @typedef {RequiredSource & Readonly<{ path: string }>} PathedSource */

/**
 * @typedef {Readonly<{
 *   browserContract: RequiredSource;
 *   contract: RequiredSource;
 *   desktopBridge: RequiredSource;
 *   features: ReadonlyArray<PathedSource>;
 *   githubContract: RequiredSource;
 *   inventory: RequiredSource;
 *   mcpServersContract: RequiredSource;
 *   mergeContract: RequiredSource;
 *   projectLinksContract: RequiredSource;
 *   projectWorkspaceContract: RequiredSource;
 *   sessionBackgroundContract: RequiredSource;
 *   sessionTriageContract: RequiredSource;
 *   shipContract: RequiredSource;
 *   methods: RequiredSource;
 *   nodeFeatureHandlers: RequiredSource;
 *   nodeSnapshotContract: RequiredSource;
 *   operationFiles: ReadonlyArray<PathedSource>;
 *   sdkFeatureBindings: RequiredSource;
 *   sdkSources: ReadonlyArray<PathedSource>;
 *   surfaceGaps: RequiredSource;
 *   tree: ReadonlyArray<RequiredSource>;
 *   treeFindings: ReadonlyArray<string>;
 *   voicePolicy: RequiredSource;
 * }>} RegistrySources
 */

/**
 * @typedef {Readonly<{
 *   compactFiles: ReadonlyArray<string>;
 *   findings: ReadonlyArray<string>;
 *   snapshotFindings: ReadonlyArray<string>;
 * }>} SnapshotDrift
 */

/**
 * @typedef {Readonly<{
 *   compactFiles: ReadonlyArray<string>;
 *   compactSources: Readonly<Record<string, string>>;
 *   contractMethods: ReadonlyArray<string>;
 *   desktopExemptions: ReadonlyArray<string> | false;
 *   desktopMethods: ReadonlyArray<DesktopMethod>;
 *   featureOperations: ReadonlyArray<FeatureOperation>;
 *   gapReasons: ReadonlyArray<string>;
 *   surfaceGaps: ReadonlyArray<SurfaceGap>;
 *   helpRows: ReadonlyArray<HelpUsageRow>;
 *   inventory: ReadonlyArray<InventoryRow>;
 *   nodeFeatureHandlers: ReadonlyArray<string>;
 *   protocolMethods: ReadonlyArray<string>;
 *   sdkOperations: ReadonlyArray<string>;
 *   streamInventory?: ReadonlyArray<StreamInventoryRow>;
 *   streamOperations?: ReadonlyArray<string>;
 *   voiceToolBindings: ReadonlyArray<VoiceToolBinding>;
 * }>} CatalogSources
 */

/**
 * @typedef {Readonly<{
 *   cases: ReadonlyArray<RegistryParityCase>;
 *   findings: ReadonlyArray<string>;
 *   helpRows: ReadonlyArray<HelpUsageRow>;
 *   notices?: ReadonlyArray<string>;
 *   operations?: ReadonlyArray<SurfaceOperationRow>;
 *   voiceToolBindings: ReadonlyArray<VoiceToolBinding>;
 *   warnings?: ReadonlyArray<string>;
 * }>} InspectionInput
 */

/**
 * @typedef {Readonly<{
 *   agentToolGapKinds: ReadonlyArray<GapKindPolicy>;
 *   agentToolGaps: ReadonlyArray<AgentToolGap>;
 *   contractMethods: ReadonlyArray<string>;
 *   desktopExemptions: ReadonlyArray<string> | false;
 *   desktopMethods: ReadonlyArray<DesktopMethod>;
 *   featureOperations: ReadonlyArray<FeatureOperation>;
 *   gapReasons: ReadonlyArray<string>;
 *   surfaceGaps: ReadonlyArray<SurfaceGap>;
 *   helpRows: ReadonlyArray<HelpUsageRow>;
 *   inventory: ReadonlyArray<InventoryRow>;
 *   nodeFeatureHandlers: ReadonlyArray<string>;
 *   operationRegistrationFindings: ReadonlyArray<string>;
 *   protocolMethods: ReadonlyArray<string>;
 *   sdkClientFindings: ReadonlyArray<string>;
 *   sdkOperations: ReadonlyArray<string>;
 *   streamInventory: ReadonlyArray<StreamInventoryRow>;
 *   streamOperations: ReadonlyArray<string>;
 *   surfaceGapKinds: ReadonlyArray<GapKindPolicy>;
 *   voiceToolBindings: ReadonlyArray<VoiceToolBinding>;
 * }>} ParsedSources
 */

/** @param {string} root @param {string} path */
const absolutePath = (root, path) => resolve(root, ...path.split("/"));

/**
 * @param {string} path
 * @param {number} maximumBytes
 * @returns {string | false}
 */
const readBoundedFile = (path, maximumBytes) => {
  try {
    const metadata = lstatSync(path);
    if (!metadata.isFile() || metadata.isSymbolicLink()) return false;
    if (metadata.size > maximumBytes) return false;
    return readFileSync(path, "utf8");
  } catch {
    return false;
  }
};

/** @param {string} source @param {RegExp} pattern */
const quotedMatches = (source, pattern) =>
  [...source.matchAll(pattern)].flatMap((match) =>
    match[1] === undefined ? [] : [match[1]],
  );

/**
 * @param {string} match
 * @param {string | undefined} literal
 */
const replaceSourceComment = (match, literal) =>
  literal === undefined ? match.replaceAll(/[^\n]/gu, " ") : literal;

/** @param {string} source */
const stripSourceComments = (source) =>
  source.replaceAll(
    /("(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|`(?:\\[\s\S]|[^`\\])*`)|\/\*[\s\S]*?\*\/|\/\/[^\n]*/gu,
    replaceSourceComment,
  );

/**
 * @param {string} source
 * @returns {ReadonlyArray<string>}
 */
export const parseProtocolMethods = (source) => {
  const block =
    /export const LOCAL_NODE_REQUEST_METHODS = \[([\s\S]*?)\] as const/u.exec(
      source,
    );
  return block === null
    ? []
    : quotedMatches(
        stripSourceComments(block[1] ?? ""),
        /"([a-z][a-z0-9.-]*(?:\.[a-z0-9-]+)*)"/gu,
      );
};

/**
 * The methods of a request payload union: its `LocalNodeRequest<"<method>", ...>`
 * rows, or a feature union's `readonly method: "<method>"` rows.
 * @param {string} source
 * @returns {ReadonlyArray<string>}
 */
export const parseContractMethods = (source) =>
  quotedMatches(
    source,
    /(?:LocalNodeRequest<\s*|readonly method:\s*)"([a-z][a-z0-9.-]*)"/gu,
  );

/**
 * A tree usage as a person types it; the global options are the same for
 * every command, so no usage repeats them.
 * @param {string} usage
 */
export const legacyUsage = (usage) => `maia ${usage}`;

/**
 * @typedef {Readonly<{
 *   availability: "implemented" | "source_implemented_candidate";
 *   family: string;
 *   operations: ReadonlyArray<string>;
 *   usage: string;
 * }>} TreeLeafRow
 */

/**
 * Leaf rows of one command-tree feature fragment:
 * `["<usage>", 0 | 1, "<operation>" | ["<operation>", ...] | "", ...]`.
 * @param {string} source
 * @returns {ReadonlyArray<TreeLeafRow>}
 */
export const parseTreeLeaves = (source) =>
  [
    ...stripSourceComments(source).matchAll(
      /\[\s*"([a-z][^"]*)",\s*([01]),\s*(""|"[a-z][a-z0-9.-]*"|\[[^\]]*\])/gu,
    ),
  ].flatMap((match) => {
    const usage = match[1];
    if (usage === undefined) return [];
    /** @type {TreeLeafRow} */
    const row = {
      availability:
        match[2] === "0" ? "implemented" : "source_implemented_candidate",
      family: usage.split(" ")[0] ?? "",
      operations: quotedMatches(match[3] ?? "", /"([a-z][a-z0-9.-]*)"/gu),
      usage: legacyUsage(usage),
    };
    return [row];
  });

/**
 * Each inventory row once per tree usage that names its method; a method no
 * leaf names keeps `usage: false`.
 * @param {ReadonlyArray<InventoryRow>} inventory
 * @param {ReadonlyArray<TreeLeafRow>} leaves
 * @returns {ReadonlyArray<InventoryRow>}
 */
export const joinTreeUsages = (inventory, leaves) =>
  inventory.flatMap((row) => {
    const usages = leaves
      .filter((leaf) => leaf.operations.includes(row.method))
      .map((leaf) => leaf.usage);
    return usages.length === 0
      ? [row]
      : usages.map((usage) => ({ ...row, usage }));
  });

/**
 * `[classification, method, sdkOperation?]` rows; the command tree holds every
 * usage and `MAIA_SURFACE_GAPS` the reason a method has none.
 * Classification 4 has no SDK operation.
 * @param {string} source
 * @returns {ReadonlyArray<InventoryRow>}
 */
export const parseCliInventory = (source) => {
  const block =
    /const inventoryRows = \[([\s\S]*?)\] as const satisfies readonly InventoryRow\[\]/u.exec(
      source,
    );
  if (block === null) return [];
  const pattern =
    /\[\s*([0-4])\s*,\s*"([a-z][a-z0-9.-]*)"((?:\s*,\s*"[^"\r\n]*")*)\s*,?\s*\]/gu;
  return [...(block[1] ?? "").matchAll(pattern)].flatMap((match) => {
    const classification = CLASSIFICATIONS[Number(match[1])];
    const method = match[2];
    if (classification === undefined || method === undefined) return [];
    const labels = quotedMatches(match[3] ?? "", /"([^"\r\n]*)"/gu);
    /** @type {InventoryRow} */
    const row = {
      classification,
      method,
      sdkOperation: (match[1] === "4" ? undefined : labels[0]) ?? false,
      usage: false,
    };
    return [row];
  });
};

/**
 * @typedef {Readonly<{
 *   operationId: string;
 *   sdkStream: string;
 *   usage: string;
 * }>} StreamInventoryRow
 */

/**
 * Node stream operations the CLI reads: `[operation, SDK stream]`, with the
 * usage of the tree leaf that names the operation.
 * @param {string} source
 * @param {ReadonlyArray<TreeLeafRow>} [leaves]
 * @returns {ReadonlyArray<StreamInventoryRow>}
 */
export const parseCliStreamInventory = (source, leaves = []) => {
  const block =
    /const streamInventoryRows = \[([\s\S]*?)\] as const satisfies readonly StreamInventoryRow\[\]/u.exec(
      source,
    );
  if (block === null) return [];
  const pattern =
    /\[\s*"([a-z][a-z0-9.-]*)"\s*,\s*"([A-Za-z][A-Za-z0-9]*)"\s*,?\s*\]/gu;
  return [...(block[1] ?? "").matchAll(pattern)].flatMap((match) => {
    const operationId = match[1];
    const sdkStream = match[2];
    const usage = leaves.find((leaf) =>
      leaf.operations.includes(operationId ?? ""),
    )?.usage;
    return operationId === undefined ||
      sdkStream === undefined ||
      usage === undefined
      ? []
      : [{ operationId, sdkStream, usage }];
  });
};

/** @param {string} source @returns {ReadonlyArray<string>} */
export const parseStreamOperationIds = (source) => {
  const block = /NODE_API_STREAM_OPERATION_IDS = \[([\s\S]*?)\] as const/u.exec(
    source,
  );
  return block === null
    ? []
    : quotedMatches(block[1] ?? "", /"([a-z][a-z0-9.-]*)"/gu);
};

/**
 * @param {string} source
 * @param {string} typeName
 * @returns {ReadonlyArray<string>}
 */
const parseSdkClientOperations = (source, typeName) => {
  const start = source.indexOf(`export type ${typeName} =`);
  const openingBrace = source.indexOf("{", start);
  if (start < 0 || openingBrace < 0) return [];
  const body = source.slice(openingBrace);
  const end = body.search(/\n\s*\};/u);
  return end < 0
    ? []
    : quotedMatches(body.slice(0, end), /readonly ([A-Za-z][A-Za-z0-9]*):/gu);
};

/**
 * @param {string} source
 * @returns {ReadonlyArray<string>}
 */
export const parseSdkOperations = (source) =>
  parseSdkClientOperations(source, "LocalNodeClient");

/**
 * The client types the SDK binds protocol `sdk.client` names to, read from
 * its `FeatureSdkClient` conditional type.
 * @param {string} source
 * @returns {ReadonlyArray<string>}
 */
export const parseSdkClientRoots = (source) =>
  [
    ...(
      /\btype FeatureSdkClient<[^>]*> =([^;]*);/u.exec(
        stripSourceComments(source),
      )?.[1] ?? ""
    ).matchAll(/"[a-z][a-z0-9-]*"\s*\?\s*([A-Z][A-Za-z0-9]*)\b/gu),
  ].flatMap((match) => (match[1] === undefined ? [] : [match[1]]));

/**
 * Each SDK client type name with the modules that declare it.
 * @param {ReadonlyArray<readonly [string, string]>} sdkFiles
 * @returns {ReadonlyMap<string, ReadonlyArray<readonly [string, string]>>}
 */
const indexSdkClientDeclarations = (sdkFiles) =>
  sdkFiles.reduce((index, file) => {
    quotedMatches(
      stripSourceComments(file[1]),
      /^export type ([A-Z][A-Za-z0-9]*Client)\b/gmu,
    ).forEach((name) => {
      index.set(name, [...(index.get(name) ?? []), file]);
    });
    return index;
  }, /** @type {Map<string, ReadonlyArray<readonly [string, string]>>} */ (new Map()));

/**
 * The types a client type intersects, before its own members.
 * @param {string} name
 * @param {string} source
 * @returns {ReadonlyArray<string>}
 */
const sdkClientIntersections = (name, source) =>
  (
    new RegExp(`\\bexport type ${name} =([^{;]*)`, "u").exec(
      stripSourceComments(source),
    )?.[1] ?? ""
  )
    .split("&")
    .map((member) => member.trim())
    .filter((member) => member !== "");

/**
 * @typedef {Readonly<{
 *   findings: ReadonlyArray<string>;
 *   operations: ReadonlyArray<string>;
 * }>} SdkDiscovery
 */

/** @param {ReadonlyArray<string>} findings @returns {SdkDiscovery} */
const sdkFindings = (findings) => ({ findings, operations: [] });

/**
 * The members of one client type and, depth first, of each client type it
 * intersects; a type the walk already read adds nothing.
 * @param {ReadonlyMap<string, ReadonlyArray<readonly [string, string]>>} declarations
 * @param {string} name
 * @param {Set<string>} visited
 * @returns {SdkDiscovery}
 */
const walkSdkClient = (declarations, name, visited) => {
  if (visited.has(name)) return sdkFindings([]);
  visited.add(name);
  const found = declarations.get(name) ?? [];
  const [declaration] = found;
  if (declaration === undefined || found.length > 1)
    return sdkFindings([
      `SDK client type ${name} must be declared once under ${SDK_SOURCE_DIRECTORY}, found ${String(found.length)}`,
    ]);
  const [path, source] = declaration;
  const members = sdkClientIntersections(name, source).map((member) =>
    /^[A-Z][A-Za-z0-9]*Client$/u.test(member)
      ? walkSdkClient(declarations, member, visited)
      : sdkFindings([
          `${path}: ${name} intersects ${member}, which is not a client type the parity check can read`,
        ]),
  );
  return {
    findings: members.flatMap((member) => member.findings),
    operations: [
      ...parseSdkClientOperations(source, name),
      ...members.flatMap((member) => member.operations),
    ],
  };
};

/**
 * Every SDK operation a protocol binding may name: the members of each
 * client root and of every client type it intersects, found by walking the
 * SDK's own types so that a new client needs no edit here.
 * @param {string} bindingsSource
 * @param {ReadonlyArray<readonly [string, string]>} sdkFiles path and source of each SDK module
 * @returns {SdkDiscovery}
 */
export const discoverSdkOperations = (bindingsSource, sdkFiles) => {
  const declarations = indexSdkClientDeclarations(sdkFiles);
  /** @type {Set<string>} */
  const visited = new Set();
  const roots = parseSdkClientRoots(bindingsSource);
  const walked = roots.map((root) =>
    walkSdkClient(declarations, root, visited),
  );
  return {
    findings: [
      ...emptyParseFinding("SDK client roots", roots.length),
      ...walked.flatMap((client) => client.findings),
    ],
    operations: walked.flatMap((client) => client.operations),
  };
};

/** @param {string} source @returns {ReadonlyArray<VoiceToolBinding>} */
export const parseVoiceToolBindings = (source) =>
  [
    ...stripSourceComments(source).matchAll(
      /\[\s*"([a-z][a-z0-9.-]*)"\s*,\s*"([a-z][a-z0-9.-]*)"\s*,\s*"([A-Za-z][A-Za-z0-9]*)"\s*,\s*(true|false)\s*,?\s*\]/gu,
    ),
  ].flatMap((match) => {
    const action = match[1];
    const method = match[2];
    const sdkOperation = match[3];
    if (
      action === undefined ||
      method === undefined ||
      sdkOperation === undefined
    )
      return [];
    return [
      {
        action,
        method,
        releaseQualified: match[4] === "true",
        sdkOperation,
      },
    ];
  });

/** @param {string} source @param {string} name */
const parseFeatureProjection = (source, name) => {
  const match = new RegExp(
    `\\b${name}:\\s*(?:false|"([^"\\r\\n]+)")`,
    "u",
  ).exec(source);
  if (match === null) return;
  return match[1] ?? false;
};

/** @param {string} source */
const parseFeatureVoiceProjection = (source) => {
  if (/\bvoice:\s*\{/u.test(source)) return true;
  if (/\bvoice:\s*false/u.test(source)) return false;
  return;
};

/** Whether the operation is a coordinator tool; `undefined` when the field is missing. @param {string} source */
const parseFeatureCoordinatorProjection = (source) => {
  if (/\bcoordinator:\s*\{/u.test(source)) return true;
  if (/\bcoordinator:\s*false/u.test(source)) return false;
  return;
};

/** @param {string} source @param {string} name @returns {boolean | undefined} */
const parseFeatureFlag = (source, name) => {
  const value = new RegExp(`\\b${name}:\\s*(true|false)\\b`, "u").exec(
    source,
  )?.[1];
  return value === undefined ? undefined : value === "true";
};

const AGENT_ACCESS = /\bagent:\s*\{\s*access:\s*"([a-z-]+)"/u;

/**
 * TypeScript requires the agent exposure; a fixture without one reads as unsupported.
 * @param {string} source
 * @returns {false | Pick<FeatureOperation, "agentAccess" | "cli" | "coordinator" | "desktop" | "loopbackOnly" | "mobile" | "paired" | "personConfirms" | "sessionTool" | "voice">}
 */
const parseFeatureProjections = (source) => {
  const cli = parseFeatureFlag(source, "cli");
  const paired = parseFeatureFlag(source, "paired");
  const coordinator = parseFeatureCoordinatorProjection(source);
  const desktop = parseFeatureProjection(source, "desktop");
  const mobile = parseFeatureProjection(source, "mobile");
  const voice = parseFeatureVoiceProjection(source);
  if (
    cli === undefined ||
    coordinator === undefined ||
    desktop === undefined ||
    mobile === undefined ||
    paired === undefined ||
    voice === undefined
  )
    return false;
  return {
    agentAccess: AGENT_ACCESS.exec(source)?.[1] ?? "unsupported",
    cli,
    coordinator,
    desktop,
    loopbackOnly: parseFeatureFlag(source, "loopbackOnly") === true,
    mobile,
    paired,
    personConfirms: /\bconfirmedBy:\s*"person"/u.test(source),
    sessionTool: /\bsession:\s*\{/u.test(source),
    voice,
  };
};

/** @param {string} source */
const parseFeatureRisk = (source) =>
  /\brisk:\s*"(read|reversible|consequential|destructive)"/u.exec(source)?.[1];

/**
 * `sdk: false` marks an operation with no SDK method, which the CLI inventory lists as a protocol entry.
 * @param {string} source
 * @returns {{ sdkClient: string | false | undefined; sdkOperation: string | false | undefined }}
 */
const parseFeatureSdk = (source) => {
  if (/\bsdk:\s*false\b/u.test(source))
    return { sdkClient: false, sdkOperation: false };
  const sdk =
    /\bsdk:\s*\{\s*client:\s*"([a-z][a-z0-9-]*)",\s*operation:\s*"([A-Za-z][A-Za-z0-9]*)",?\s*\}/u.exec(
      source,
    );
  return { sdkClient: sdk?.[1], sdkOperation: sdk?.[2] };
};

/** @param {string} source */
const parseFeatureOperationFields = (source) => {
  const nodeHandler = /\bnodeHandler:\s*"([a-z][A-Za-z0-9]*)"/u.exec(
    source,
  )?.[1];
  const risk = parseFeatureRisk(source);
  const releaseQualified = /\breleaseQualified:\s*(true|false)/u.exec(
    source,
  )?.[1];
  const projectionSource =
    /\bprojections:\s*\{([\s\S]*?)\n\s*\},\s*\n\s*sdk:/u.exec(source)?.[1];
  const { sdkClient, sdkOperation } = parseFeatureSdk(source);
  if (
    nodeHandler === undefined ||
    releaseQualified === undefined ||
    risk === undefined ||
    projectionSource === undefined ||
    sdkClient === undefined ||
    sdkOperation === undefined
  )
    return false;
  return {
    nodeHandler,
    projectionSource,
    releaseQualified,
    risk,
    sdkClient,
    sdkOperation,
  };
};

/** @param {string} method @param {string} source */
const parseFeatureOperation = (method, source) => {
  const fields = parseFeatureOperationFields(source);
  if (fields === false) return [];
  const projections = parseFeatureProjections(fields.projectionSource);
  if (projections === false) return [];
  return [
    {
      ...projections,
      commandId: /\bidempotency:\s*"command-id"/u.test(source),
      method,
      nodeHandler: fields.nodeHandler,
      releaseQualified: fields.releaseQualified === "true",
      revisionGuard: /\brevisionGuard:\s*true\b/u.test(source),
      risk: fields.risk,
      sdkClient: fields.sdkClient,
      sdkOperation: fields.sdkOperation,
    },
  ];
};

/**
 * The source with each `agent: NAME` written out as the exposure the file's
 * `const NAME = { access: "…" }` holds, so a shared exposure reads like an
 * inline one.
 * @param {string} source
 */
const withSharedAgentExposures = (source) => {
  /** @type {Map<string, string>} */
  const exposures = new Map(
    Array.from(
      source.matchAll(
        /\bconst ([A-Z][A-Z0-9_]*) = \{\s*access:\s*"([a-z-]+)"/gu,
      ),
      (match) => [String(match[1]), String(match[2])],
    ),
  );
  return source.replaceAll(
    /\bagent: ([A-Z][A-Z0-9_]*),/gu,
    (/** @type {string} */ whole, /** @type {string} */ name) => {
      const access = exposures.get(name);
      return access === undefined ? whole : `agent: { access: "${access}" },`;
    },
  );
};

/** A scope's `*_FEATURE_OPERATIONS` list; its body is group 1. */
const FEATURE_OPERATIONS_LIST =
  /export const [A-Z][A-Z0-9_]*_FEATURE_OPERATIONS = \[([\s\S]*?)\] as const satisfies readonly MaiaFeatureOperationDescriptor\[\];/u;
/** One operation file's descriptor; its object is group 1. */
const OPERATION_DESCRIPTOR =
  /export const [A-Z][A-Z0-9_]*_OPERATION = (\{[\s\S]*?\}) as const satisfies MaiaFeatureOperationDescriptor;/u;
/** Each exported `*_OPERATION` constant of an operation file; its name is group 1. */
const OPERATION_EXPORTS = /\bexport const ([A-Z][A-Z0-9_]*_OPERATION)\b/gu;

/**
 * @param {string} source
 * @returns {ReadonlyArray<FeatureOperation>}
 */
export const parseFeatureOperations = (source) => {
  const text = withSharedAgentExposures(stripSourceComments(source));
  const block =
    FEATURE_OPERATIONS_LIST.exec(text) ?? OPERATION_DESCRIPTOR.exec(text);
  if (block === null) return [];
  const body = block[1] ?? "";
  const starts = [...body.matchAll(/\{\s*method:\s*"([a-z][a-z0-9.-]*)",/gu)];
  return starts.flatMap((match, index) => {
    const method = match[1];
    const start = match.index;
    if (method === undefined || start === undefined) return [];
    const end = starts[index + 1]?.index ?? body.length;
    return parseFeatureOperation(method, body.slice(start, end));
  });
};

/**
 * Each operation file declares one descriptor that parses, and its scope's
 * `feature.ts` lists it: a file the feature omits would otherwise still
 * read as a registered operation here.
 * @param {ReadonlyArray<readonly [string, string]>} operationFiles path and source of each operation file
 * @param {ReadonlyMap<string, string>} featureSources source of each feature file by path
 * @returns {ReadonlyArray<string>}
 */
export const inspectOperationRegistration = (operationFiles, featureSources) =>
  operationFiles.flatMap(([path, source]) => {
    const names = quotedMatches(stripSourceComments(source), OPERATION_EXPORTS);
    const [name] = names;
    if (name === undefined)
      return [`${path}: operation file exports no *_OPERATION descriptor`];
    if (names.length > 1)
      return [`${path}: operation file exports more than one descriptor`];
    if (parseFeatureOperations(source).length !== 1)
      return [`${path}: ${name} could not be parsed`];
    const featurePath = `${path.slice(0, path.indexOf("/operations/"))}/feature.ts`;
    const feature = featureSources.get(featurePath);
    if (feature === undefined)
      return [`${path}: ${featurePath} is not a feature source`];
    const list =
      FEATURE_OPERATIONS_LIST.exec(stripSourceComments(feature))?.[1] ?? "";
    return new RegExp(`\\b${name}\\b`, "u").test(list)
      ? []
      : [`${path}: ${name} is not registered in ${featurePath}`];
  });

/** One `kind: { ... }` entry of a gap kind table. @param {RegExpMatchArray} match @returns {GapKindPolicy} */
const readGapKindEntry = (match) => {
  const fields = new Map(
    Array.from(
      (match[3] ?? "").matchAll(/\b(decision|owner|review):\s*"([^"\r\n]*)"/gu),
      (field) => /** @type {const} */ ([field[1], field[2] ?? ""]),
    ),
  );
  return {
    decision: fields.get("decision") ?? false,
    kind: match[1] ?? match[2] ?? "",
    owner: fields.get("owner") ?? "",
    review: fields.get("review") ?? false,
  };
};

/**
 * The kinds a gap table may name, in order, each with its owner and the
 * decision or review day the table gives it.
 * @param {string} source
 * @param {"MAIA_AGENT_TOOL_GAP_KINDS" | "MAIA_SURFACE_GAP_KINDS"} table
 * @returns {ReadonlyArray<GapKindPolicy>}
 */
export const parseGapKindPolicies = (source, table) => {
  const block =
    new RegExp(
      `\\bexport const ${table} = \\{([\\s\\S]*?)\\n\\} as const`,
      "u",
    ).exec(stripSourceComments(source))?.[1] ?? "";
  const entry = /(?:"([^"\r\n]*)"|([\w$-]+))\s*:\s*\{([^{}]*)\}/gu;
  // Text that no entry reads becomes a kind with no owner, so the check
  // fails it instead of skipping it.
  const unread = block.replaceAll(entry, "").replaceAll(/[\s,]+/gu, "");
  /** @type {GapKindPolicy} */
  const unreadKind = {
    decision: false,
    kind: unread.slice(0, 60),
    owner: "",
    review: false,
  };
  return [
    ...Array.from(block.matchAll(entry), readGapKindEntry),
    ...(unread === "" ? [] : [unreadKind]),
  ];
};

/**
 * The fixed list of reasons a row of `MAIA_SURFACE_GAPS` may name, read from
 * the kinds that own it.
 * @param {string} source
 * @returns {ReadonlyArray<string>}
 */
export const parseSurfaceGapReasons = (source) =>
  parseGapKindPolicies(source, "MAIA_SURFACE_GAP_KINDS").map(
    (policy) => policy.kind,
  );

/**
 * The rows of `MAIA_AGENT_TOOL_GAPS`: a person's operation with no Session
 * tool and the kind of reason it has none.
 * @param {string} source
 * @returns {ReadonlyArray<AgentToolGap>}
 */
export const parseAgentToolGaps = (source) =>
  Array.from(
    (
      /\bMAIA_AGENT_TOOL_GAPS = \[([\s\S]*?)\n\] as const/u.exec(
        stripSourceComments(source),
      )?.[1] ?? ""
    ).matchAll(/\[\s*"([^"\r\n]*)",\s*"([^"\r\n]*)",?\s*\]/gu),
    (match) => ({ kind: match[2] ?? "", method: match[1] ?? "" }),
  );

/**
 * The rows of `MAIA_SURFACE_GAPS`: an operation, the reason a surface lacks
 * it and the ask that closes it.
 * @param {string} source
 * @returns {ReadonlyArray<SurfaceGap>}
 */
export const parseSurfaceGaps = (source) =>
  Array.from(
    (
      /\bMAIA_SURFACE_GAPS = \[([\s\S]*?)\n\] as const/u.exec(
        stripSourceComments(source),
      )?.[1] ?? ""
    ).matchAll(
      /\[\s*"([^"\r\n]*)",\s*"([^"\r\n]*)"(?:,\s*"([^"\r\n]*)")?,?\s*\]/gu,
    ),
    (match) => ({
      ask: match[3] ?? false,
      method: match[1] ?? "",
      reason: match[2] ?? "",
    }),
  );

/** @param {string} source @returns {ReadonlyArray<string>} */
export const parseNodeFeatureHandlers = (source) => {
  const block =
    /export const NODE_FEATURE_HANDLERS: NodeFeatureHandlerTable = \{([\s\S]*?)\n\};/u.exec(
      stripSourceComments(source),
    );
  return block === null
    ? []
    : quotedMatches(block[1] ?? "", /^ {2}([a-z][A-Za-z0-9]*):/gmu);
};

/** @param {string} source @returns {ReadonlyArray<DesktopMethod>} */
export const parseDesktopReviewedMethods = (source) => {
  const block = /const DESKTOP_NODE_METHODS:[\s\S]*?=\s*\[([\s\S]*?)\];/u.exec(
    stripSourceComments(source),
  );
  if (block === null) return [];
  return [
    ...(block[1] ?? "").matchAll(
      /\(\s*"([a-z][a-z0-9.-]*)",\s*DesktopRisk::(Read|Reversible|Consequential|Destructive),?\s*\)/gu,
    ),
  ].flatMap((match) => {
    const method = match[1];
    const risk = match[2];
    if (method === undefined || risk === undefined) return [];
    return [{ method, risk: risk.toLowerCase() }];
  });
};

/**
 * The consequential Desktop methods sent without a native sheet, or `false`
 * when the reviewed exemption table is missing.
 * @param {string} source
 * @returns {ReadonlyArray<string> | false}
 */
export const parseDesktopConfirmationExemptions = (source) => {
  const block =
    /const NATIVE_CONFIRMATION_EXEMPT_METHODS:[\s\S]*?=\s*\[([\s\S]*?)\];/u.exec(
      stripSourceComments(source),
    );
  return block === null
    ? false
    : quotedMatches(block[1] ?? "", /"([a-z][a-z0-9.-]*)"/gu);
};

/** @param {string} usage @param {string} flag */
const usageHasFlag = (usage, flag) => usage.includes(flag);

/**
 * @param {InventoryRow} row
 * @returns {"mutation" | "read"}
 */
const classifyKind = (row) => {
  if (
    MUTATION_WITHOUT_COMMAND_ID.has(row.method) ||
    PERSIST_BEFORE_EXTERNAL.has(row.method)
  ) {
    return "mutation";
  }
  if (row.usage !== false && usageHasFlag(row.usage, "--command-id")) {
    return "mutation";
  }
  return "read";
};

/** @param {string} usage */
const hasRevisionGuard = (usage) =>
  usageHasFlag(usage, "--expected-revision") ||
  /(?:^|\s)--expected-[a-z-]+-revision(?:\s|$)/u.test(usage);

/**
 * @param {InventoryRow} row
 * @param {"mutation" | "read"} kind
 */
const classifyRecovery = (row, kind) => {
  if (row.classification === "unavailable_protocol_only") return "unavailable";
  if (PERSIST_BEFORE_EXTERNAL.has(row.method)) {
    return "outcome_unknown_receipt_replay";
  }
  if (kind === "mutation") {
    if (row.usage === false) return "none";
    return hasRevisionGuard(row.usage)
      ? "receipt_replay_and_revision_guard"
      : "receipt_replay";
  }
  if (row.usage !== false && usageHasFlag(row.usage, "--after")) {
    return "cursor_replay";
  }
  return "none";
};

/**
 * @param {InventoryRow} row
 * @param {HelpUsageRow | false} help
 */
const classifyRelease = (row, help) => {
  if (row.classification === "desktop_lifecycle_owner_only") {
    return "desktop_lifecycle_owner_only";
  }
  if (
    row.classification ===
    "internal_test_only_source_candidate_release_disabled"
  ) {
    return "internal_test_authority_hidden";
  }
  if (row.classification === "unavailable_protocol_only") {
    return "unavailable_protocol_only";
  }
  if (help !== false && help.availability === "implemented") {
    return "help_implemented_not_agents_implemented";
  }
  return "source_implemented_candidate";
};

/**
 * @param {InventoryRow} row
 * @returns {"compact" | "lossless" | "not_in_cli"}
 */
const classifyCliPresentation = (row) => {
  if (row.usage === false) return "not_in_cli";
  return COMPACT_METHODS.has(row.method) ? "compact" : "lossless";
};

/**
 * @param {InventoryRow} row
 * @returns {Readonly<{
 *   cli: "compact" | "lossless" | "not_in_cli";
 *   sdk: "lossless" | "not_exposed";
 * }>}
 */
const classifyPresentation = (row) => ({
  cli: classifyCliPresentation(row),
  sdk: row.sdkOperation === false ? "not_exposed" : "lossless",
});

/**
 * @param {InventoryRow} row
 * @param {ReadonlyMap<string, HelpUsageRow>} helpByUsage
 * @returns {RegistryParityCase}
 */
const buildInventoryCase = (row, helpByUsage) => {
  const help =
    row.usage === false ? false : (helpByUsage.get(row.usage) ?? false);
  const kind = classifyKind(row);
  return {
    classification: row.classification,
    helpAvailability: help === false ? "omitted" : help.availability,
    helpFamily: help === false ? false : help.family,
    helpUsage: row.usage,
    kind,
    method: row.method,
    presentation: classifyPresentation(row),
    recovery: classifyRecovery(row, kind),
    releaseStatus: classifyRelease(row, help),
    sdkOperation: row.sdkOperation,
  };
};

/** @param {HelpUsageRow} help @returns {RegistryParityCase} */
const buildHelpOnlyCase = (help) => ({
  classification: "help_only",
  helpAvailability: help.availability,
  helpFamily: help.family,
  helpUsage: help.usage,
  kind: "read",
  method: false,
  presentation: { cli: "lossless", sdk: "not_exposed" },
  recovery: "none",
  releaseStatus: "help_implemented_not_agents_implemented",
  sdkOperation: false,
});

/** @param {string} usage */
const isHelpOnlyUsage = (usage) =>
  usage === "maia version" ||
  usage.startsWith("maia help") ||
  usage.startsWith("maia doctor") ||
  usage.startsWith("maia completion") ||
  usage === "maia mcp [--worker [--credential-file <path> --origin <url>]]" ||
  usage.startsWith("maia login") ||
  usage.startsWith("maia agent") ||
  usage === "maia dashboard [--plain]" ||
  // Forgets a paired Node's files on this machine; it asks no Node.
  usage === "maia node pair remove <name>" ||
  usage === "maia terminal shell-integration <bash|zsh|fish>";

/** @param {ReadonlyArray<string>} left @param {ReadonlyArray<string>} right */
const missingFrom = (left, right) => {
  const seen = new Set(right);
  return left.filter((item) => !seen.has(item));
};

/** @param {string} label @param {ReadonlyArray<string>} items */
const missingFindings = (label, items) =>
  items.map((item) => `${label} is missing ${item}`);

/** @param {string} label @param {ReadonlyArray<string>} left @param {ReadonlyArray<string>} right */
const inspectPair = (label, left, right) =>
  missingFindings(label, missingFrom(left, right));

/**
 * @param {ReadonlyArray<string>} compactFiles
 * @param {Readonly<Record<string, string>>} compactSources
 */
const inspectCompactFiles = (compactFiles, compactSources) => {
  const unexpected = compactFiles.filter(
    (path) => !EXPECTED_COMPACT_FILES.includes(path),
  );
  const missing = EXPECTED_COMPACT_FILES.filter(
    (path) => !Object.hasOwn(compactSources, path),
  );
  const exportFindings = EXPECTED_COMPACT_FILES.flatMap((path) => {
    const source = compactSources[path];
    if (source === undefined) return [];
    return (COMPACT_EXPORTS[path] ?? []).flatMap((name) =>
      source.includes(`export const ${name}`)
        ? []
        : [`${path} is missing export ${name}`],
    );
  });
  return [
    ...unexpected.map((path) => `unexpected CLI compact source ${path}`),
    ...missing.map((path) => `CLI compact source is missing ${path}`),
    ...exportFindings,
  ];
};

/** @param {CatalogSources} sources */
const inspectMethodPairs = (sources) => {
  const inventoryMethods = sources.inventory.map((row) => row.method);
  const inventorySdk = sources.inventory.flatMap((row) =>
    row.sdkOperation === false ? [] : [row.sdkOperation],
  );
  return [
    ...inspectPair(
      "protocol method catalog",
      sources.protocolMethods,
      inventoryMethods,
    ),
    ...inspectPair("CLI inventory", inventoryMethods, sources.protocolMethods),
    ...inspectPair(
      "protocol payload union",
      sources.protocolMethods,
      sources.contractMethods,
    ),
    ...inspectPair(
      "protocol method catalog versus payload",
      sources.contractMethods,
      sources.protocolMethods,
    ),
    ...inspectPair("SDK LocalNodeClient", inventorySdk, sources.sdkOperations),
    ...inspectPair(
      "CLI inventory SDK names",
      sources.sdkOperations,
      inventorySdk,
    ),
  ];
};

/** @param {CatalogSources} sources */
const inspectUsagePairs = (sources) => {
  const helpUsages = sources.helpRows.map((row) => row.usage);
  const inventoryUsages = [
    ...sources.inventory.flatMap((row) =>
      row.usage === false ? [] : [row.usage],
    ),
    ...(sources.streamInventory ?? []).map((row) => row.usage),
  ];
  const publicHelp = helpUsages.filter((usage) => !isHelpOnlyUsage(usage));
  return [
    ...inspectPair(
      "help usage",
      inventoryUsages.filter((usage) => usage !== "maia [--json] version"),
      helpUsages,
    ),
    ...inspectPair("CLI callable usage", publicHelp, inventoryUsages),
    ...(new Set(sources.protocolMethods).size === sources.protocolMethods.length
      ? []
      : ["protocol method catalog has duplicate methods"]),
    ...(new Set(helpUsages).size === helpUsages.length
      ? []
      : ["help usage rows are not unique"]),
  ];
};

/** @param {CatalogSources} sources */
const inspectVoiceToolBindings = (sources) => {
  const actions = sources.voiceToolBindings.map((binding) => binding.action);
  return [
    ...(new Set(actions).size === actions.length
      ? []
      : ["voice tool action bindings are not unique"]),
    ...sources.voiceToolBindings.flatMap((binding) => {
      const inventory = sources.inventory.find(
        (row) => row.method === binding.method,
      );
      return [
        ...(sources.protocolMethods.includes(binding.method)
          ? []
          : [`voice tool protocol method is missing ${binding.method}`]),
        ...(sources.sdkOperations.includes(binding.sdkOperation)
          ? []
          : [`voice tool SDK operation is missing ${binding.sdkOperation}`]),
        ...(inventory?.sdkOperation === binding.sdkOperation
          ? []
          : [`voice tool CLI inventory binding is missing ${binding.action}`]),
        ...(binding.releaseQualified
          ? [
              `voice tool action is unexpectedly release-qualified ${binding.action}`,
            ]
          : []),
      ];
    }),
  ];
};

const CALLABLE_CLI_CLASSIFICATIONS = new Set([
  "callable_foundation",
  "callable_source_candidate_release_disabled",
]);

const SDK_ONLY_CLI_CLASSIFICATIONS = new Set([
  "desktop_lifecycle_owner_only",
  "internal_test_only_source_candidate_release_disabled",
]);

/** A command, an SDK method with no command, or a protocol entry alone. @param {FeatureOperation} operation @param {InventoryRow | undefined} inventory */
const featureCliClassificationMatches = (operation, inventory) => {
  const classification = inventory?.classification ?? "";
  if (operation.cli) return CALLABLE_CLI_CLASSIFICATIONS.has(classification);
  return operation.sdkOperation === false
    ? classification === "unavailable_protocol_only"
    : SDK_ONLY_CLI_CLASSIFICATIONS.has(classification);
};

/** @param {FeatureOperation} operation @param {InventoryRow | undefined} inventory */
const featureCliProjectionMatches = (operation, inventory) =>
  operation.cli ? inventory?.usage !== false : inventory?.usage === false;

/**
 * @param {Readonly<{
 *   hasVoiceBinding: boolean;
 *   inventory: InventoryRow | undefined;
 *   operation: FeatureOperation;
 *   sources: CatalogSources;
 * }>} input
 * @returns {ReadonlyArray<readonly [boolean, string]>}
 */
const featureOperationChecks = ({
  hasVoiceBinding,
  inventory,
  operation,
  sources,
}) => [
  [sources.protocolMethods.includes(operation.method), "protocol method"],
  [
    operation.sdkOperation === false ||
      sources.sdkOperations.includes(operation.sdkOperation),
    "SDK operation",
  ],
  [inventory?.sdkOperation === operation.sdkOperation, "CLI inventory"],
  [featureCliClassificationMatches(operation, inventory), "CLI classification"],
  [featureCliProjectionMatches(operation, inventory), "CLI projection"],
  [operation.voice === hasVoiceBinding, "voice projection"],
  [operation.mobile === false, "mobile denial"],
  [!operation.releaseQualified, "release qualification denial"],
];

/** @param {CatalogSources} sources @param {FeatureOperation} operation */
const inspectFeatureOperation = (sources, operation) => {
  const inventory = sources.inventory.find(
    ({ method }) => method === operation.method,
  );
  const hasVoice = sources.voiceToolBindings.some(
    ({ method }) => method === operation.method,
  );
  return featureOperationChecks({
    hasVoiceBinding: hasVoice,
    inventory,
    operation,
    sources,
  }).flatMap(([matches, label]) =>
    matches
      ? []
      : [`feature registry ${label} drifted for ${operation.method}`],
  );
};

/** @param {CatalogSources} sources */
const inspectFeatureNodeCatalog = (sources) => {
  const registered = [
    ...new Set(sources.featureOperations.map(({ nodeHandler }) => nodeHandler)),
  ];
  return [
    ...inspectPair(
      "Node feature handler catalog",
      registered,
      sources.nodeFeatureHandlers,
    ),
    ...inspectPair(
      "feature registry Node handlers",
      sources.nodeFeatureHandlers,
      registered,
    ),
  ];
};

/** The owner-approved consequential methods Desktop sends without a sheet (D-076). */
const EXPECTED_DESKTOP_CONFIRMATION_EXEMPTIONS = [
  "terminal.input.write",
  "turn.send",
];

/** @param {CatalogSources} sources */
const inspectDesktopConfirmationExemptions = (sources) => {
  if (sources.desktopExemptions === false)
    return ["Desktop native confirmation exemptions could not be parsed"];
  const exemptions = sources.desktopExemptions;
  return [
    ...(JSON.stringify(exemptions.toSorted()) ===
    JSON.stringify(EXPECTED_DESKTOP_CONFIRMATION_EXEMPTIONS)
      ? []
      : ["Desktop confirmation exemptions differ from the approved set"]),
    ...exemptions.flatMap((method) =>
      sources.desktopMethods.some(
        (candidate) =>
          candidate.method === method && candidate.risk === "consequential",
      )
        ? []
        : [
            `Desktop confirmation exemption is not a reviewed consequential method ${method}`,
          ],
    ),
  ];
};

/** @param {CatalogSources} sources */
const inspectFeatureDesktopCatalog = (sources) => {
  const registered = sources.featureOperations.flatMap(({ desktop, method }) =>
    desktop === false ? [] : [method],
  );
  const reviewed = sources.desktopMethods.map(({ method }) => method);
  return [
    ...(new Set(reviewed).size === reviewed.length
      ? []
      : ["Desktop reviewed renderer methods are not unique"]),
    ...inspectPair("Desktop reviewed renderer methods", registered, reviewed),
    ...inspectPair("feature registry Desktop projection", reviewed, registered),
    ...sources.desktopMethods.flatMap(({ method, risk }) => {
      const operation = sources.featureOperations.find(
        (candidate) => candidate.method === method,
      );
      return operation === undefined || operation.risk === risk
        ? []
        : [`Desktop reviewed risk class drifted for ${method}`];
    }),
  ];
};

/**
 * Every request method has a feature entry, and every entry names a request
 * method: the registry describes the whole protocol, not a part of it.
 * @param {ReadonlyArray<string>} protocolMethods
 * @param {ReadonlyArray<string>} featureMethods
 * @returns {ReadonlyArray<string>}
 */
export const inspectFeatureCoverage = (protocolMethods, featureMethods) => [
  ...inspectPair(
    "feature registry operations",
    protocolMethods,
    featureMethods,
  ),
  ...inspectPair("protocol request methods", featureMethods, protocolMethods),
];

/** @param {CatalogSources} sources */
const inspectFeatureRegistry = (sources) => {
  const methods = sources.featureOperations.map(({ method }) => method);
  return [
    ...(new Set(methods).size === methods.length
      ? []
      : ["feature registry operation methods are not unique"]),
    ...inspectFeatureCoverage(sources.protocolMethods, methods),
    ...inspectFeatureNodeCatalog(sources),
    ...inspectFeatureDesktopCatalog(sources),
    ...inspectDesktopConfirmationExemptions(sources),
    ...sources.featureOperations.flatMap((operation) =>
      inspectFeatureOperation(sources, operation),
    ),
  ];
};

/** Each stream command names a protocol stream operation; TypeScript checks its SDK stream. @param {CatalogSources} sources */
const inspectStreamInventory = (sources) =>
  (sources.streamInventory ?? []).flatMap((row) => [
    ...((sources.streamOperations ?? []).includes(row.operationId)
      ? []
      : [`CLI stream inventory names unknown operation ${row.operationId}`]),
  ]);

/**
 * Every request method has a CLI usage or a written exemption: a descriptor
 * with `cli: false` and its row in `MAIA_SURFACE_GAPS`. A method with
 * neither is a finding, and an exemption beside a usage is a stale one.
 * @param {ReadonlyArray<string>} protocolMethods
 * @param {ReadonlyArray<InventoryRow>} inventory
 * @param {Readonly<{
 *   featureOperations: ReadonlyArray<Pick<FeatureOperation, "cli" | "method">>;
 *   surfaceGaps: ReadonlyArray<Pick<SurfaceGap, "method">>;
 * }>} exposure
 * @returns {ReadonlyArray<string>}
 */
export const inspectCliCoverage = (
  protocolMethods,
  inventory,
  { featureOperations, surfaceGaps },
) =>
  protocolMethods.flatMap((method) => {
    const hasUsage = inventory.some(
      (row) => row.method === method && row.usage !== false,
    );
    const exempt =
      featureOperations.some(
        (operation) => operation.method === method && !operation.cli,
      ) && surfaceGaps.some((gap) => gap.method === method);
    if (hasUsage && exempt)
      return [
        `CLI parity: the exemption for ${method} is stale, it has a usage`,
      ];
    return hasUsage || exempt
      ? []
      : [`CLI parity: ${method} has neither a usage nor an exemption`];
  });

const ASK_ID_PATTERN = /^SP-R[1-9]\d*$/u;
/** Where a finding sends the reader to fix a row. */
const SURFACE_GAPS_ROW = `row of MAIA_SURFACE_GAPS (${SOURCE_PATHS.surfaceGaps})`;

/** @param {Pick<FeatureOperation, "cli" | "paired">} operation */
const missingSurfaces = (operation) =>
  [
    ...(operation.cli ? [] : ["has no CLI command"]),
    ...(operation.paired ? [] : ["is not callable by a paired browser"]),
  ].join(" and ");

/**
 * @param {string} label
 * @param {SurfaceGap} gap
 * @param {ReadonlyArray<string>} reasons
 */
const inspectNamedGap = (label, gap, reasons) => [
  ...(reasons.includes(gap.reason)
    ? []
    : [
        `${label} names the reason "${gap.reason}", which is not in the list: use one of ${reasons.join(", ")} in its ${SURFACE_GAPS_ROW}`,
      ]),
  ...(gap.ask === false || ASK_ID_PATTERN.test(gap.ask)
    ? []
    : [
        `${label} names the ask "${gap.ask}": write it as SP-R<n> in its ${SURFACE_GAPS_ROW}`,
      ]),
  ...(gap.reason === "pending-ask" && gap.ask === false
    ? [
        `${label} is pending an ask and names none: add "SP-R<n>" as the third value of its ${SURFACE_GAPS_ROW}`,
      ]
    : []),
];

/**
 * @param {Pick<FeatureOperation, "cli" | "method" | "paired">} operation
 * @param {ReadonlyArray<SurfaceGap>} rows the rows that name the operation
 * @param {ReadonlyArray<string>} reasons
 */
const inspectOperationGap = (operation, rows, reasons) => {
  const label = `Surface parity: ${operation.method}`;
  const [gap, ...repeated] = rows;
  if (operation.cli && operation.paired)
    return gap === undefined
      ? []
      : [
          `${label} has a CLI command and is callable by a paired browser: remove its stale ${SURFACE_GAPS_ROW}`,
        ];
  if (gap === undefined)
    return [
      `${label} ${missingSurfaces(operation)} and names no reason: add a ${SURFACE_GAPS_ROW} with a reason (${reasons.join(", ")}), or give it the surface`,
    ];
  return [
    ...(repeated.length === 0
      ? []
      : [
          `${label} has ${String(rows.length)} rows: keep one ${SURFACE_GAPS_ROW}`,
        ]),
    ...inspectNamedGap(label, gap, reasons),
  ];
};

/**
 * B3 (D-354, D-367): an operation that has no CLI command, or that a paired
 * browser may not call, has one row in `MAIA_SURFACE_GAPS` with a reason from
 * the fixed list and, for a pending one, the ask that closes it. A row for an
 * operation that has both surfaces, or that the registry does not hold, is stale.
 * @param {ReadonlyArray<Pick<FeatureOperation, "cli" | "method" | "paired">>} featureOperations
 * @param {ReadonlyArray<SurfaceGap>} surfaceGaps
 * @param {ReadonlyArray<string>} reasons
 * @returns {ReadonlyArray<string>}
 */
export const inspectSurfaceGaps = (featureOperations, surfaceGaps, reasons) => [
  ...featureOperations.flatMap((operation) =>
    inspectOperationGap(
      operation,
      surfaceGaps.filter((gap) => gap.method === operation.method),
      reasons,
    ),
  ),
  ...surfaceGaps.flatMap((gap) =>
    featureOperations.some((operation) => operation.method === gap.method)
      ? []
      : [
          `Surface parity: ${gap.method} is not a registered operation: remove its stale ${SURFACE_GAPS_ROW}`,
        ],
  ),
];

/** Where a B4 finding sends the reader to fix a row. */
const AGENT_TOOL_GAPS_ROW = `row of MAIA_AGENT_TOOL_GAPS (${SOURCE_PATHS.surfaceGaps})`;

/**
 * A person reaches it from the CLI or Desktop, no Session tool projects it
 * and its descriptor does not keep it for people.
 * @param {Pick<FeatureOperation, "agentAccess" | "cli" | "desktop" | "sessionTool">} operation
 */
const lacksAgentTool = (operation) =>
  (operation.cli || operation.desktop !== false) &&
  !operation.sessionTool &&
  operation.agentAccess !== "human-only";

/**
 * B4 (TOOLS-PARITY): what a person does from the CLI or Desktop, an agent
 * does through a Session tool, unless the descriptor keeps it for people
 * with its reason or one `MAIA_AGENT_TOOL_GAPS` row names why it has none
 * yet. A row for an operation that needs none is stale; the compiler refuses
 * an unknown operation or kind.
 * @param {ReadonlyArray<Pick<FeatureOperation, "agentAccess" | "cli" | "desktop" | "method" | "sessionTool">>} featureOperations
 * @param {ReadonlyArray<AgentToolGap>} gaps
 * @returns {ReadonlyArray<string>}
 */
export const inspectAgentToolGaps = (featureOperations, gaps) =>
  featureOperations.flatMap((operation) => {
    const label = `Agent tool parity: ${operation.method}`;
    const rows = gaps.filter((gap) => gap.method === operation.method).length;
    if (!lacksAgentTool(operation))
      return rows === 0
        ? []
        : [`${label} needs no row: remove its stale ${AGENT_TOOL_GAPS_ROW}`];
    if (rows === 0)
      return [
        `${label} is a person's operation with no Session tool and no named exception: give it a Session tool in its descriptor, mark its agent exposure human-only with the reason, or add a ${AGENT_TOOL_GAPS_ROW} with its kind`,
      ];
    return rows === 1
      ? []
      : [`${label} has ${String(rows)} rows: keep one ${AGENT_TOOL_GAPS_ROW}`];
  });

/**
 * Each `MAIA_AGENT_TOOL_GAPS` row names a kind of `MAIA_AGENT_TOOL_GAP_KINDS`.
 * @param {ReadonlyArray<AgentToolGap>} gaps
 * @param {ReadonlyArray<GapKindPolicy>} kinds
 * @returns {ReadonlyArray<string>}
 */
export const inspectAgentToolGapKinds = (gaps, kinds) =>
  gaps.flatMap((gap) =>
    kinds.some((policy) => policy.kind === gap.kind)
      ? []
      : [
          `Agent tool parity: ${gap.method} names the kind "${gap.kind}", which is not in MAIA_AGENT_TOOL_GAP_KINDS: use one of ${kinds.map((policy) => policy.kind).join(", ")} in its ${AGENT_TOOL_GAPS_ROW}`,
        ],
  );

/** The kinds of gap that close or come back for review. */
const TEMPORARY_GAP_KINDS = new Set([
  "pending",
  "pending-ask",
  "release-disabled",
]);
/** The kinds of gap a decision keeps; any other kind fails. */
const STRUCTURAL_GAP_KINDS = new Set([
  "access-setup",
  "desktop-app",
  "node-internal",
  "person-surface",
  "secret-entry",
]);
const MAXIMUM_REVIEW_DAYS = 90;
const MILLISECONDS_PER_DAY = 86_400_000;
const MAINTAINERS_ROLE =
  /^[A-Za-z][A-Za-z-]*(?: [A-Za-z][A-Za-z-]*)* maintainers$/u;
const DECISION_IDS = /^D-\d+(?:, D-\d+)*$/u;

/** The day number of a real `YYYY-MM-DD` UTC date, or NaN. @param {string} date */
const utcDay = (date) => {
  const time = Date.parse(`${date}T00:00:00Z`);
  return Number.isNaN(time) ||
    new Date(time).toISOString().slice(0, 10) !== date
    ? Number.NaN
    : time / MILLISECONDS_PER_DAY;
};

/** @param {GapKindPolicy} policy @param {string} today */
const reviewDayFindings = ({ owner, review }, today) => {
  if (review === false)
    return [
      `is temporary and names no review day: give it review: "YYYY-MM-DD" (UTC, at most ${String(MAXIMUM_REVIEW_DAYS)} days ahead)`,
    ];
  const days = utcDay(review) - utcDay(today);
  if (Number.isNaN(days))
    return [
      `names the review day "${review}", which is not a real UTC day: write it as YYYY-MM-DD`,
    ];
  if (days < 0)
    return [
      `was due for review on ${review} (today is ${today} UTC): its owner${owner === "" ? "" : `, ${owner},`} closes its rows or sets the next review day, at most ${String(MAXIMUM_REVIEW_DAYS)} days ahead,`,
    ];
  return days > MAXIMUM_REVIEW_DAYS
    ? [
        `names the review day ${review}, more than ${String(MAXIMUM_REVIEW_DAYS)} days after today (${today} UTC): set one at most ${String(MAXIMUM_REVIEW_DAYS)} days ahead`,
      ]
    : [];
};

/** @param {string | false} decision */
const decisionFindings = (decision) => {
  if (decision === false)
    return [
      'is a structural boundary and names no decision: give it decision: "D-<n>"',
    ];
  return DECISION_IDS.test(decision)
    ? []
    : [
        `names the decision "${decision}": write it as "D-<n>" or "D-<n>, D-<n>"`,
      ];
};

/** @param {GapKindPolicy} policy */
const structuralFindings = ({ decision, review }) => [
  ...decisionFindings(decision),
  ...(review === false
    ? []
    : [
        "is a structural boundary and names a review day: remove it; the boundary stays while its decision stands,",
      ]),
];

/** @param {GapKindPolicy} policy @param {string} today */
const temporaryFindings = (policy, today) => [
  ...(policy.decision === false
    ? []
    : [
        "is temporary and names a decision: remove it; a decision keeps only a structural boundary",
      ]),
  ...reviewDayFindings(policy, today),
];

/** @param {GapKindPolicy} policy @param {string} today */
const kindRuleFindings = (policy, today) => {
  if (TEMPORARY_GAP_KINDS.has(policy.kind))
    return temporaryFindings(policy, today);
  if (STRUCTURAL_GAP_KINDS.has(policy.kind)) return structuralFindings(policy);
  return [
    `is neither temporary (${[...TEMPORARY_GAP_KINDS].join(", ")}) nor structural (${[...STRUCTURAL_GAP_KINDS].join(", ")}): use one of them, or add the kind to one of the two lists in scripts/quality/registry/registry-parity.mjs and`,
  ];
};

/** @param {GapKindPolicy} policy @param {string} today */
const kindPolicyFindings = (policy, today) => [
  ...(MAINTAINERS_ROLE.test(policy.owner)
    ? []
    : [
        `names the owner "${policy.owner}": name the maintainers role that owns it, such as "Node maintainers",`,
      ]),
  ...kindRuleFindings(policy, today),
];

/**
 * G1 (D-354): each kind of gap names the maintainers role that owns it. A
 * temporary kind (`pending`, `pending-ask`, `release-disabled`) names the
 * UTC day its rows are next reviewed, at most 90 days ahead, and fails the
 * day after; a structural kind names the decision that keeps it instead.
 * Any other kind, and table text no entry reads, fails.
 * @param {ReadonlyArray<GapKindPolicy>} policies
 * @param {"MAIA_AGENT_TOOL_GAP_KINDS" | "MAIA_SURFACE_GAP_KINDS"} table
 * @param {string} today the current UTC day, `YYYY-MM-DD`
 * @returns {ReadonlyArray<string>}
 */
export const inspectGapKindPolicies = (policies, table, today) =>
  Number.isNaN(utcDay(today))
    ? [`Gap review: today "${today}" is not a real UTC day`]
    : policies.flatMap((policy) =>
        kindPolicyFindings(policy, today).map(
          (finding) =>
            `Gap review: ${table} kind "${policy.kind}" ${finding} in ${SOURCE_PATHS.surfaceGaps}`,
        ),
      );

/**
 * B1 (D-354): an operation the web calls has a real CLI usage; a named
 * reason does not count, since a person at a terminal still cannot do it.
 * @param {WebPlacements} placements
 * @param {ReadonlyArray<string>} operationsWithUsage the operations a command tree leaf names
 * @returns {ReadonlyArray<string>}
 */
const inspectWebCliUsage = (placements, operationsWithUsage) => {
  if (placements === "absent") return [];
  if (placements === "invalid")
    return [
      `${WEB_PLACEMENTS_SOURCE}: could not be read as { live, named, proposed }, each a map of operation id to files; regenerate it with the web app's map script`,
    ];
  return placements.live.flatMap((operationId) =>
    operationsWithUsage.includes(operationId)
      ? []
      : [
          `Surface parity: the web calls ${operationId}, which has no CLI command: add a leaf naming it to the command tree (apps/cli/src/<feature>/tree/tree.ts), or move the web to an operation that has one`,
        ],
  );
};

/**
 * B2 (D-354): an operation the web calls through the generic SDK call. A
 * warning, never a finding.
 * @param {WebPlacements} placements
 * @param {ReadonlyArray<SurfaceOperationRow>} operations
 * @returns {ReadonlyArray<string>}
 */
const inspectWebSdkMethods = (placements, operations) =>
  typeof placements === "string"
    ? []
    : placements.live.flatMap((operationId) =>
        operations.some(
          (row) => row.operationId === operationId && row.sdkMethod === "call",
        )
          ? [
              `Surface parity: the web reaches ${operationId} through the generic SDK call: add a typed SDK method and bind it as sdk.operation in its descriptor`,
            ]
          : [],
      );

/** @param {unknown} value @returns {value is Readonly<Record<string, unknown>>} */
const isRecord = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** @param {unknown} value */
const isPlacementMap = (value) =>
  isRecord(value) &&
  Object.values(value).every(
    (files) =>
      Array.isArray(files) && files.every((file) => typeof file === "string"),
  );

/**
 * `{ live, named, proposed }`, each a map of operation id to the files under
 * `apps/web/src` that place it. The check reads `live`: the operations the web calls.
 * @param {string} content
 * @returns {WebPlacements}
 */
export const parseWebPlacements = (content) => {
  try {
    /** @type {unknown} */
    const value = JSON.parse(content);
    return isRecord(value) &&
      isRecord(value.live) &&
      [value.live, value.named, value.proposed].every(isPlacementMap)
      ? { live: Object.keys(value.live).toSorted() }
      : "invalid";
  } catch {
    return "invalid";
  }
};

/** @param {string} root @returns {WebPlacements} */
export const readWebPlacements = (root) => {
  const path = absolutePath(root, WEB_PLACEMENTS_SOURCE);
  if (lstatSync(path, { throwIfNoEntry: false }) === undefined) return "absent";
  const content = readBoundedFile(path, MAXIMUM_SOURCE_BYTES);
  return content === false ? "invalid" : parseWebPlacements(content);
};

/** Said when the web placements file is absent, so that a skipped rule is never silent. */
export const WEB_PLACEMENTS_ABSENT_NOTICE = `Surface parity: B1 (a CLI command for every operation the web calls) and B2 (a typed SDK method for each) were skipped because ${WEB_PLACEMENTS_SOURCE} is absent`;

/**
 * One row per registry operation: each feature file's operations in its
 * order, then each operation file's, by path.
 * @param {ReadonlyArray<FeatureOperation>} featureOperations
 * @param {ReadonlyArray<InventoryRow>} inventory
 * @param {ReadonlyArray<SurfaceGap>} surfaceGaps
 * @returns {ReadonlyArray<SurfaceOperationRow>}
 */
const buildSurfaceOperations = (featureOperations, inventory, surfaceGaps) =>
  featureOperations.map((operation) => ({
    ask:
      surfaceGaps.find((gap) => gap.method === operation.method)?.ask ?? false,
    cliUsages: inventory.flatMap((row) =>
      row.method === operation.method && row.usage !== false ? [row.usage] : [],
    ),
    loopbackOnly: operation.loopbackOnly,
    operationId: operation.method,
    paired: operation.paired,
    reason:
      surfaceGaps.find((gap) => gap.method === operation.method)?.reason ??
      false,
    sdkMethod: operation.sdkOperation,
  }));

/** @param {CatalogSources} sources */
const inspectCatalogPairs = (sources) => [
  ...inspectMethodPairs(sources),
  ...inspectUsagePairs(sources),
  ...inspectCliCoverage(sources.protocolMethods, sources.inventory, sources),
  ...inspectSurfaceGaps(
    sources.featureOperations,
    sources.surfaceGaps,
    sources.gapReasons,
  ),
  ...inspectStreamInventory(sources),
  ...inspectVoiceToolBindings(sources),
  ...inspectFeatureRegistry(sources),
];

/**
 * Operations whose leaf binds the guard another way, each with its reason:
 * `approval.respond` and `inbox.respond` show the person the request and bind
 * its digest; `node bootstrap` fixes the guard at revision 0, the unowned Node,
 * and the person confirms the digest-bound preview at the terminal;
 * `connection login start` shows the connection and sends the revision it
 * read, and `run create` fixes the guard at revision 0, the run that does not
 * exist yet.
 */
const GRAMMAR_POLICY_EXEMPTIONS = new Set([
  "approval.respond",
  "connection.login.start",
  "inbox.respond",
  // `project page <verb> --file` reads the revisions a change expects from
  // its file: a patch names one per op, which no single flag can (K1).
  "project.page.archive",
  "project.page.patch",
  "project.page.restore",
  "run.create",
  // `session reconcile` records each orphaned child under its own command ID;
  // a rerun lists no child it already reconciled (D-SPAWN).
  "session.spawn.record",
  "team-workspace.bootstrap.apply",
  "team-workspace.bootstrap.preview",
]);

/**
 * The grammar follows each operation's policy: a revision guard needs an
 * `--expected-*` flag and command-ID idempotency a `--command-id` flag. A
 * two-phase leaf carries both in the preview it confirms from stdin.
 * @param {CatalogSources} sources
 */
const inspectGrammarPolicy = (sources) => {
  const policy = new Map(
    sources.featureOperations.map((operation) => [operation.method, operation]),
  );
  return sources.inventory.flatMap((row) => {
    const operation = policy.get(row.method);
    if (
      operation === undefined ||
      row.usage === false ||
      row.usage.includes("--confirm-stdin") ||
      row.usage.includes("--input-stdin") ||
      GRAMMAR_POLICY_EXEMPTIONS.has(row.method)
    )
      return [];
    return [
      ...(operation.revisionGuard && !row.usage.includes("--expected-")
        ? [`CLI usage lacks a revision flag for ${row.method}`]
        : []),
      ...(operation.commandId && !row.usage.includes("--command-id")
        ? [`CLI usage lacks --command-id for ${row.method}`]
        : []),
    ];
  });
};

/** @param {CatalogSources} sources */
const inspectSourceAgreement = (sources) => [
  ...inspectGrammarPolicy(sources),
  ...inspectCatalogPairs(sources),
  ...inspectCompactFiles(sources.compactFiles, sources.compactSources),
];

/** @param {RegistryParityCase} entry */
const isTurnMethod = (entry) =>
  typeof entry.method === "string" && entry.method.startsWith("turn.");

/** @param {RegistryParityCase} entry */
const isMisclassifiedTurnCase = (entry) =>
  entry.classification !== "callable_source_candidate_release_disabled" ||
  entry.helpAvailability !== "source_implemented_candidate" ||
  entry.helpFamily !== "session" ||
  entry.presentation.cli !== "lossless" ||
  entry.releaseStatus !== "source_implemented_candidate";

const EXACT_TURN_METHODS = [
  "turn.attachment.policy",
  "turn.attachment.read",
  "turn.cancel",
  "turn.interrupt",
  "turn.queue.edit",
  "turn.queue.list",
  "turn.queue.promote",
  "turn.send",
  "turn.show",
  "turn.steer.confirm",
  "turn.steer.preview",
  "turn.wait",
];

/**
 * A method has one case per usage that names it, so one that a shortcut leaf
 * also reaches (`session turn queue cancel`) counts once.
 * @param {ReadonlyArray<RegistryParityCase>} cases
 */
const inspectTurnInvariants = (cases) => {
  const turnCases = cases.filter(isTurnMethod);
  const wrong = turnCases.filter(isMisclassifiedTurnCase);
  return [
    ...([...new Set(turnCases.map((entry) => entry.method))]
      .toSorted()
      .join("\n") === EXACT_TURN_METHODS.join("\n")
      ? []
      : [
          "public Turn inventory must contain attachment.policy, attachment.read, cancel, interrupt, queue.edit, queue.list, queue.promote, send, show, steer.confirm, steer.preview, and wait",
        ]),
    ...(wrong.length === 0
      ? []
      : ["public Turn methods must remain release-disabled candidates"]),
    ...(turnCases.every((entry) => entry.sdkOperation !== false)
      ? []
      : ["public Turn methods must retain lossless SDK operations"]),
    ...(COMPACT_METHODS.has("turn.interrupt")
      ? ["turn.interrupt must not use a public compact projector"]
      : []),
  ];
};

/** @param {ReadonlyArray<RegistryParityCase>} cases */
const inspectReleaseInvariants = (cases) => {
  const implemented = cases.filter(
    (entry) => entry.helpAvailability === "implemented",
  );
  const labeled = implemented.filter(
    (entry) =>
      entry.releaseStatus === "help_implemented_not_agents_implemented",
  );
  return [
    ...(implemented.length === labeled.length
      ? []
      : ["help implemented rows must not claim AGENTS Implemented"]),
  ];
};

/** @param {ReadonlyArray<RegistryParityCase>} cases */
const inspectLockedInvariants = (cases) => [
  ...inspectTurnInvariants(cases),
  ...inspectReleaseInvariants(cases),
];

/**
 * A CLI command of a Node stream operation: a read that resumes from a cursor.
 * @param {StreamInventoryRow} row
 * @param {ReadonlyMap<string, HelpUsageRow>} helpByUsage
 * @returns {RegistryParityCase}
 */
const buildStreamCase = (row, helpByUsage) => {
  const help = helpByUsage.get(row.usage) ?? false;
  return {
    classification: "callable_source_candidate_release_disabled",
    helpAvailability: help === false ? "omitted" : help.availability,
    helpFamily: help === false ? false : help.family,
    helpUsage: row.usage,
    kind: "read",
    method: row.operationId,
    presentation: { cli: "lossless", sdk: "lossless" },
    recovery: "cursor_replay",
    releaseStatus: "source_implemented_candidate",
    sdkOperation: row.sdkStream,
  };
};

/**
 * @param {ReadonlyArray<HelpUsageRow>} helpRows
 * @param {ReadonlyArray<InventoryRow>} inventory
 * @param {ReadonlyArray<StreamInventoryRow>} [streamInventory]
 */
const buildRegistryCases = (helpRows, inventory, streamInventory = []) => {
  const helpByUsage = new Map(helpRows.map((row) => [row.usage, row]));
  // `login gateway` is a login usage that one Node operation also owns.
  const operationUsages = new Set(inventory.map((row) => row.usage));
  return [
    ...inventory.map((row) => buildInventoryCase(row, helpByUsage)),
    ...streamInventory.map((row) => buildStreamCase(row, helpByUsage)),
    ...helpRows
      .filter(
        (row) => isHelpOnlyUsage(row.usage) && !operationUsages.has(row.usage),
      )
      .map(buildHelpOnlyCase),
  ];
};

/** The SDK's one resume path: no other client source puts a parent claim on a resume. */
const RESUME_PATH = "packages/sdk/src/session-supervision/";
/** The SDK client: the one client source that builds a `session.resume` request. */
const RESUME_CLIENT_PATH = "packages/sdk/src/client/";
const RESUME_SEND_PATTERN = /\bresumeSession\(|\(\s*"session\.resume"\s*,/gu;
const RESUME_REQUEST_PATTERN =
  /\bmethod:\s*"session\.resume"\s*,\s*parameters\b/u;
const RESUME_CAST_PATTERN = /\bas\s+SupervisedResumeClaim\b/u;

/** @param {string} relativePath */
const isClientSource = (relativePath) =>
  /^(?:apps|packages|scripts)\/.+\.(?:js|mjs|ts|tsx)$/u.test(relativePath) &&
  !/\.test\.|^packages\/protocol\//u.test(relativePath) &&
  !relativePath.startsWith(RESUME_PATH);

/**
 * The arguments of a call: the text after its opening parenthesis, up to the
 * one that closes it.
 * @param {string} rest
 */
const callArguments = (rest) => {
  const close = [...rest.matchAll(/[()]/gu)].reduce(
    (state, { 0: character, index }) => {
      if (state.end >= 0) return state;
      if (character === "(") return { ...state, depth: state.depth + 1 };
      return state.depth === 0
        ? { ...state, end: index }
        : { ...state, depth: state.depth - 1 };
    },
    { depth: 0, end: -1 },
  );
  return close.end < 0 ? rest : rest.slice(0, close.end);
};

/**
 * A resume of an ended child waits for its parent's reconciliation (D-236),
 * and that wait lives in `resumeSupervised`, which alone attaches the parent
 * claim. The signature of the SDK's `resumeSession` is the guard: it takes no
 * claim but a `SupervisedResumeClaim`, which that function alone makes. This
 * text check backs it where a type does not reach, comments aside: a call
 * site that names a `parent` in a resume, a `session.resume` request built by
 * hand, which no SDK method checks, and a cast that forges the claim.
 * @param {string} relativePath
 * @param {string} content
 * @returns {ReadonlyArray<string>}
 */
export const inspectResumeClaim = (relativePath, content) => {
  if (!isClientSource(relativePath)) return [];
  const source = stripSourceComments(content);
  const fix = `resume through resumeSupervised (@maiaos/sdk/node/effect), which waits for reconciliation first (D-236)`;
  return [
    [...source.matchAll(RESUME_SEND_PATTERN)].some((match) =>
      /\bparent\b/u.test(
        callArguments(source.slice(match.index + match[0].length)),
      ),
    ) && `session.resume is sent with a parent claim outside ${RESUME_PATH}`,
    !relativePath.startsWith(RESUME_CLIENT_PATH) &&
      RESUME_REQUEST_PATTERN.test(source) &&
      `a session.resume request is built by hand outside ${RESUME_CLIENT_PATH}`,
    RESUME_CAST_PATTERN.test(source) &&
      `a value is cast to SupervisedResumeClaim outside ${RESUME_PATH}`,
  ].flatMap((finding) =>
    finding === false ? [] : [`${relativePath}: ${finding}; ${fix}`],
  );
};

/**
 * @param {string} relativePath
 * @param {string} content
 * @returns {ReadonlyArray<string>}
 */
export const inspectSnapshotContent = (relativePath, content) => {
  const stale = STALE_SNAPSHOT_PATTERNS.filter((pattern) =>
    pattern.test(content),
  ).map(
    (pattern) =>
      `${relativePath}: stale 42-row help snapshot (${pattern.source})`,
  );
  const live = LIVE_MAIA_PATTERN.test(content)
    ? [`${relativePath}: live @maia/ identifier is forbidden`]
    : [];
  return [...stale, ...live, ...inspectResumeClaim(relativePath, content)];
};

/**
 * @param {number} files
 * @param {number} totalBytes
 * @param {ReadonlyArray<string>} findings
 * @returns {ScanState}
 */
const scanState = (files, totalBytes, findings) => ({
  compactFiles: /** @type {string[]} */ ([]),
  files,
  findings,
  snapshotFindings: /** @type {string[]} */ ([]),
  totalBytes,
});

/** @param {ScanState} budget */
const inspectScanBudget = (budget) => {
  if (budget.files > MAXIMUM_SCAN_FILES) {
    return scanState(budget.files, budget.totalBytes, [
      "registry scan exceeds the file bound",
    ]);
  }
  if (budget.totalBytes > MAXIMUM_SCAN_TOTAL_BYTES) {
    return scanState(budget.files, budget.totalBytes, [
      "registry scan exceeds the byte bound",
    ]);
  }
  return false;
};

/** @param {string} name */
const fileExtension = (name) => {
  const index = name.lastIndexOf(".");
  return index < 0 ? "" : name.slice(index);
};

/** @param {string} relativePath */
const fileBaseName = (relativePath) => {
  const index = relativePath.lastIndexOf("/");
  return index < 0 ? relativePath : relativePath.slice(index + 1);
};

/** @param {string} relativePath */
const isCliCompactSource = (relativePath) => {
  const base = fileBaseName(relativePath);
  return (
    relativePath.startsWith("apps/cli/src/") &&
    base.startsWith("compact") &&
    base.endsWith(".ts") &&
    !base.endsWith(".test.ts")
  );
};

/** @param {string} relativePath */
const scanFileByteLimit = (relativePath) =>
  AREA_README_RELATIVE.has(relativePath)
    ? MAXIMUM_AREA_README_BYTES
    : MAXIMUM_SCAN_FILE_BYTES;

/** @param {ScanState} state @param {string} nextRelative */
const withCompactFile = (state, nextRelative) =>
  isCliCompactSource(nextRelative)
    ? { ...state, compactFiles: [...state.compactFiles, nextRelative] }
    : state;

/**
 * @param {Readonly<{
 *   nextPath: string;
 *   nextRelative: string;
 *   nextFiles: number;
 *   nextTotal: number;
 *   state: ScanState;
 * }>} input
 */
const recordScanFile = (input) => {
  const advanced = {
    ...input.state,
    files: input.nextFiles,
    totalBytes: input.nextTotal,
  };
  if (SCAN_SKIP_RELATIVE.has(input.nextRelative)) return advanced;
  const content = readBoundedFile(
    input.nextPath,
    scanFileByteLimit(input.nextRelative),
  );
  if (content === false) {
    return {
      ...advanced,
      snapshotFindings: [
        ...advanced.snapshotFindings,
        `${input.nextRelative}: scanned file is unreadable`,
      ],
    };
  }
  return {
    ...advanced,
    snapshotFindings: [
      ...advanced.snapshotFindings,
      ...inspectSnapshotContent(input.nextRelative, content),
    ],
  };
};

/**
 * @param {string} nextPath
 * @param {string} nextRelative
 * @param {ScanState} state
 * @returns {ScanState}
 */
const visitScanFile = (nextPath, nextRelative, state) => {
  if (!SCAN_EXTENSIONS.has(fileExtension(nextRelative))) return state;
  const nextFiles = state.files + 1;
  if (nextFiles > MAXIMUM_SCAN_FILES) {
    return { ...state, findings: ["registry scan exceeds the file bound"] };
  }
  const fileMetadata = lstatSync(nextPath);
  const nextState = withCompactFile(state, nextRelative);
  if (fileMetadata.size > scanFileByteLimit(nextRelative)) {
    return {
      ...nextState,
      files: nextFiles,
      snapshotFindings: [
        ...nextState.snapshotFindings,
        `${nextRelative}: scanned file exceeds the per-file bound`,
      ],
    };
  }
  const nextTotal = state.totalBytes + fileMetadata.size;
  if (nextTotal > MAXIMUM_SCAN_TOTAL_BYTES) {
    return { ...state, findings: ["registry scan exceeds the byte bound"] };
  }
  return recordScanFile({
    nextFiles,
    nextPath,
    nextRelative,
    nextTotal,
    state: nextState,
  });
};

/**
 * @param {string} root
 * @param {string} directory
 * @returns {ReadonlyArray<import("node:fs").Dirent> | false}
 */
const readScanEntries = (root, directory) => {
  try {
    const metadata = lstatSync(directory);
    if (metadata.isSymbolicLink() || !metadata.isDirectory()) return false;
    return readdirSync(directory, { withFileTypes: true });
  } catch {
    return false;
  }
};

/**
 * @param {string} root
 * @param {string} directory
 * @param {ScanState} budget
 * @returns {ScanState}
 */
const walkScanDirectory = (root, directory, budget) => {
  const bound = inspectScanBudget(budget);
  if (bound !== false) return bound;
  const entries = readScanEntries(root, directory);
  if (entries === false) {
    return scanState(budget.files, budget.totalBytes, [
      `${relative(root, directory)}: scan path is unavailable`,
    ]);
  }
  return entries.reduce(
    (state, entry) => visitScanEntry({ directory, entry, root, state }),
    budget,
  );
};

/**
 * @param {Readonly<{
 *   directory: string;
 *   entry: import("node:fs").Dirent;
 *   root: string;
 *   state: ScanState;
 * }>} input
 * @returns {ScanState}
 */
const visitScanEntry = (input) => {
  if (input.state.findings.length > 0) return input.state;
  const nextPath = join(input.directory, input.entry.name);
  const nextRelative = relative(input.root, nextPath).split(sep).join("/");
  if (input.entry.isSymbolicLink()) return input.state;
  if (input.entry.isDirectory()) {
    return SKIP_DIRECTORY_NAMES.has(input.entry.name) ||
      SKIP_DIRECTORY_RELATIVE.has(nextRelative)
      ? input.state
      : walkScanDirectory(input.root, nextPath, input.state);
  }
  return input.entry.isFile()
    ? visitScanFile(nextPath, nextRelative, input.state)
    : input.state;
};

/** @param {string} root @param {string} name */
const inspectRootSnapshotFile = (root, name) => {
  const path = absolutePath(root, name);
  try {
    const metadata = lstatSync(path);
    if (metadata.isSymbolicLink() || !metadata.isFile()) {
      return [`${name}: scanned file is not a regular file`];
    }
    if (metadata.size > MAXIMUM_SCAN_FILE_BYTES) {
      return [`${name}: scanned file exceeds the per-file bound`];
    }
  } catch {
    return [];
  }
  const content = readBoundedFile(path, MAXIMUM_SCAN_FILE_BYTES);
  return content === false
    ? [`${name}: scanned file is unreadable`]
    : inspectSnapshotContent(name, content);
};

/** @param {string} root */
const inspectRootSnapshots = (root) => {
  const rootFiles = ["AGENTS.md", "README.md", "package.json"];
  return rootFiles.flatMap((name) => inspectRootSnapshotFile(root, name));
};

/**
 * @param {string} root
 */
const inspectSnapshotDrift = (root) => {
  const rootFindings = inspectRootSnapshots(root);
  const walked = SCAN_ROOTS.reduce(
    (state, name) => {
      const directory = absolutePath(root, name);
      if (!existsSync(directory) || state.findings.length > 0) return state;
      return walkScanDirectory(root, directory, state);
    },
    scanState(0, 0, []),
  );
  return {
    compactFiles: [...new Set(walked.compactFiles)].toSorted(),
    findings: [...walked.findings],
    snapshotFindings: [...rootFindings, ...walked.snapshotFindings].toSorted(),
  };
};

/**
 * @param {string} root
 * @param {string} path
 * @returns {RequiredSource}
 */
const readRequiredSource = (root, path) => {
  const content = readBoundedFile(
    absolutePath(root, path),
    MAXIMUM_SOURCE_BYTES,
  );
  return content === false
    ? {
        content: false,
        finding: `${path}: required registry source is missing or oversized`,
      }
    : { content, finding: false };
};

/**
 * The slice files of a fragment: the sources under its `tree/tree/` folder
 * that are neither a test nor an index, in name order. The checks read rows
 * in that order, and a leaf's first row sets its `json` mark, so name the
 * slices in the order the fragment spreads them.
 * @param {string} root
 * @param {string} treeDirectory a feature's `tree/` folder
 * @returns {ReadonlyArray<string>}
 */
const listTreeSlicePaths = (root, treeDirectory) => {
  try {
    return readdirSync(absolutePath(root, `${treeDirectory}/tree`), {
      withFileTypes: true,
    })
      .filter(
        (entry) =>
          entry.isFile() &&
          entry.name.endsWith(".ts") &&
          !entry.name.endsWith(".test.ts") &&
          entry.name !== "index.ts",
      )
      .map(({ name }) => `${treeDirectory}/tree/${name}`)
      .toSorted();
  } catch {
    return [];
  }
};

/**
 * Every feature fragment of the command tree and its slice files, read from
 * its directory so that the check reads a new fragment too.
 * @param {string} root
 * @returns {ReadonlyArray<string>}
 */
export const listTreeSourcePaths = (root) => {
  /** @param {string} relative @param {number} depth @returns {ReadonlyArray<string>} */
  const walk = (relative, depth) => {
    if (depth > 3) return [];
    try {
      return readdirSync(absolutePath(root, relative), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .flatMap((entry) => {
          const child = `${relative}/${entry.name}`;
          return entry.name === "tree"
            ? [`${child}/tree.ts`, ...listTreeSlicePaths(root, child)]
            : walk(child, depth + 1);
        });
    } catch {
      return [];
    }
  };
  const fragments = walk(TREE_SOURCE_DIRECTORY, 0).toSorted();
  return fragments.length === 0 ? [] : [...fragments, LOCAL_TREE_SOURCE];
};

/**
 * Where the rows of a fragment sit: the `leaves: [` array of a fragment, and a
 * slice file's `export const NAME: TreeFragment["leaves"] = [` array, each
 * with the indentation its row openers have.
 */
const TREE_ROW_BLOCKS = [
  { block: /\bleaves: \[([\s\S]*?)\n {2}\],\n\};/gu, opener: /^ {4}\[/gmu },
  {
    block:
      /^export const \w+: TreeFragment\["leaves"\] = \[\n([\s\S]*?)\n\];/gmu,
    opener: /^ {2}\[/gmu,
  },
];

/**
 * A fragment's leaf rows the parser could not read: every row opener of a
 * `*_LEAVES` array must parse, since no count pins the total.
 * @param {string} path
 * @param {string} source
 * @returns {ReadonlyArray<string>}
 */
export const inspectTreeFragment = (path, source) => {
  const text = stripSourceComments(source);
  const openers = TREE_ROW_BLOCKS.reduce(
    (total, { block, opener }) =>
      [...text.matchAll(block)].reduce(
        (sum, match) => sum + [...(match[1] ?? "").matchAll(opener)].length,
        total,
      ),
    0,
  );
  const parsed = parseTreeLeaves(source).length;
  return openers === parsed
    ? []
    : [
        `${path}: ${String(openers - parsed)} command tree leaf rows could not be parsed`,
      ];
};

/**
 * The operation files, and the SDK modules with the SDK's feature bindings.
 * @param {string} root
 * @param {(path: string) => RequiredSource} read
 */
const loadListedSources = (root, read) => {
  const sdkPaths = listSdkSourcePaths(root);
  return {
    operationFiles: listOperationSourcePaths(root).map((path) => ({
      ...read(path),
      path,
    })),
    sdkFeatureBindings: read(SDK_FEATURE_BINDINGS_SOURCE),
    sdkSources:
      sdkPaths.length === 0
        ? [
            {
              content: /** @type {const} */ (false),
              finding: `${SDK_SOURCE_DIRECTORY}: required registry source is missing`,
              path: SDK_SOURCE_DIRECTORY,
            },
          ]
        : sdkPaths.map((path) => ({ ...read(path), path })),
  };
};

/**
 * @param {string} root
 * @param {(path: string) => RequiredSource} read
 */
const loadTreeSources = (root, read) => {
  const paths = listTreeSourcePaths(root);
  const tree = paths.map(read);
  return {
    tree:
      paths.length === 0
        ? [
            {
              content: /** @type {const} */ (false),
              finding: `${TREE_SOURCE_DIRECTORY}: required registry source is missing`,
            },
          ]
        : tree,
    treeFindings: paths.flatMap((path, index) => {
      const content = tree[index]?.content;
      return typeof content === "string"
        ? inspectTreeFragment(path, content)
        : [];
    }),
  };
};

/** @param {string} root @returns {RegistrySources} */
const loadRegistrySources = (root) => {
  const read = (/** @type {string} */ path) => readRequiredSource(root, path);
  return {
    browserContract: read(SOURCE_PATHS.browserContract),
    contract: read(SOURCE_PATHS.contract),
    desktopBridge: read(SOURCE_PATHS.desktopBridge),
    features: FEATURE_SOURCE_PATHS.map((path) => ({ ...read(path), path })),
    githubContract: read(SOURCE_PATHS.githubContract),
    inventory: read(SOURCE_PATHS.inventory),
    mcpServersContract: read(SOURCE_PATHS.mcpServersContract),
    mergeContract: read(SOURCE_PATHS.mergeContract),
    methods: read(SOURCE_PATHS.methods),
    nodeFeatureHandlers: read(SOURCE_PATHS.nodeFeatureHandlers),
    nodeSnapshotContract: read(SOURCE_PATHS.nodeSnapshotContract),
    projectLinksContract: read(SOURCE_PATHS.projectLinksContract),
    projectWorkspaceContract: read(SOURCE_PATHS.projectWorkspaceContract),
    sessionBackgroundContract: read(SOURCE_PATHS.sessionBackgroundContract),
    sessionTriageContract: read(SOURCE_PATHS.sessionTriageContract),
    shipContract: read(SOURCE_PATHS.shipContract),
    surfaceGaps: read(SOURCE_PATHS.surfaceGaps),
    ...loadListedSources(root, read),
    ...loadTreeSources(root, read),
    voicePolicy: read(SOURCE_PATHS.voicePolicy),
  };
};

/** @param {RegistrySources} sources */
const requiredSourceFindings = (sources) =>
  Object.values(sources)
    .flat()
    .flatMap((entry) =>
      typeof entry === "string" || entry.finding === false
        ? []
        : [entry.finding],
    );

/** @param {RegistrySources} sources */
const sourcesAreComplete = (sources) =>
  sources.contract.content !== false &&
  sources.desktopBridge.content !== false &&
  sources.features.every(({ content }) => content !== false) &&
  sources.operationFiles.every(({ content }) => content !== false) &&
  sources.tree.every(({ content }) => content !== false) &&
  sources.inventory.content !== false &&
  sources.methods.content !== false &&
  sources.nodeFeatureHandlers.content !== false &&
  sources.sdkFeatureBindings.content !== false &&
  sources.sdkSources.every(({ content }) => content !== false) &&
  sources.surfaceGaps.content !== false &&
  sources.voicePolicy.content !== false;

/** @param {RequiredSource} source */
const requiredText = (source) =>
  source.content === false ? "" : source.content;

/** @param {string} root @returns {Readonly<Record<string, string>>} */
const loadCompactSources = (root) =>
  Object.fromEntries(
    EXPECTED_COMPACT_FILES.flatMap((path) => {
      const entry = readRequiredSource(root, path);
      return entry.content === false ? [] : [[path, entry.content]];
    }),
  );

/** @param {string} label @param {number} count */
const emptyParseFinding = (label, count) =>
  count === 0 ? [`${label} could not be parsed`] : [];

/**
 * @param {Readonly<{
 *   help: ReadonlyArray<HelpUsageRow>;
 *   inventory: ReadonlyArray<InventoryRow>;
 *   protocol: ReadonlyArray<string>;
 *   sdk: ReadonlyArray<string>;
 * }>} parsed
 */
const parseFailureFindings = (parsed) => [
  ...emptyParseFinding("protocol method catalog", parsed.protocol.length),
  ...emptyParseFinding("command tree leaves", parsed.help.length),
  ...emptyParseFinding("CLI operation inventory", parsed.inventory.length),
  ...emptyParseFinding("SDK LocalNodeClient", parsed.sdk.length),
];

/** @param {ReadonlyArray<RegistryParityCase>} cases */
const hasPublicTurn = (cases) =>
  cases.some(
    (entry) =>
      entry.method === "turn.interrupt" && entry.helpAvailability !== "omitted",
  );

/** @param {InspectionInput} input */
const finishInspection = (input) => {
  const uniqueFindings = [...new Set(input.findings)].toSorted();
  const report = {
    cases: input.cases,
    findingCount: uniqueFindings.length,
    findings: uniqueFindings,
    helpCandidateCount: input.helpRows.filter(
      (row) => row.availability === "source_implemented_candidate",
    ).length,
    helpFamilyCount: new Set(input.helpRows.map((row) => row.family)).size,
    helpImplementedCount: input.helpRows.filter(
      (row) => row.availability === "implemented",
    ).length,
    helpImplementedIsAgentsImplemented: /** @type {const} */ (false),
    helpUsageCount: input.helpRows.length,
    notices: input.notices ?? [],
    ok: uniqueFindings.length === 0,
    operations: input.operations ?? [],
    schemaVersion: REGISTRY_PARITY_SCHEMA_VERSION,
    turnInterruptPublic: hasPublicTurn(input.cases),
    turnOmittedFromHelp: !input.helpRows.some(
      (row) => row.family === "turn" || /\bturn\b/u.test(row.usage),
    ),
    voiceToolActions: input.voiceToolBindings.map((binding) => binding.action),
    warnings: input.warnings ?? [],
    winClaim: /** @type {const} */ (false),
  };
  return { findings: uniqueFindings, report };
};

/**
 * @param {ReadonlyArray<PathedSource>} sources
 * @returns {ReadonlyArray<readonly [string, string]>}
 */
const pathedTexts = (sources) =>
  sources.map((source) => [source.path, requiredText(source)]);

/**
 * The CLI's usages, from the command tree, and the inventory and stream
 * rows joined to them.
 * @param {RegistrySources} required
 */
const parseCliSources = (required) => {
  const leaves = required.tree.flatMap((source) =>
    parseTreeLeaves(requiredText(source)),
  );
  return {
    helpRows: leaves.map(({ availability, family, usage }) => ({
      availability,
      family,
      usage,
    })),
    inventory: joinTreeUsages(
      parseCliInventory(requiredText(required.inventory)),
      leaves,
    ),
    streamInventory: parseCliStreamInventory(
      requiredText(required.inventory),
      leaves,
    ),
  };
};

/** The request payload unions: the local-node contract's and each feature contract's. @param {RegistrySources} required */
const parseContractSources = (required) =>
  [
    required.contract,
    required.browserContract,
    required.githubContract,
    required.mergeContract,
    required.mcpServersContract,
    required.nodeSnapshotContract,
    required.projectLinksContract,
    required.projectWorkspaceContract,
    required.shipContract,
    required.sessionBackgroundContract,
    required.sessionTriageContract,
  ].flatMap((source) => parseContractMethods(requiredText(source)));

/** @param {RegistrySources} required */
const sdkFromSources = (required) => {
  const discovered = discoverSdkOperations(
    requiredText(required.sdkFeatureBindings),
    pathedTexts(required.sdkSources),
  );
  return {
    sdkClientFindings: discovered.findings,
    sdkOperations: discovered.operations,
  };
};

/** The gap tables and their kinds, read from the one file that holds them. @param {string} source */
const gapsFromSource = (source) => ({
  agentToolGapKinds: parseGapKindPolicies(source, "MAIA_AGENT_TOOL_GAP_KINDS"),
  agentToolGaps: parseAgentToolGaps(source),
  gapReasons: parseSurfaceGapReasons(source),
  surfaceGapKinds: parseGapKindPolicies(source, "MAIA_SURFACE_GAP_KINDS"),
  surfaceGaps: parseSurfaceGaps(source),
});

/** @param {RegistrySources} required @returns {ParsedSources} */
const parseLoadedSources = (required) => ({
  ...parseCliSources(required),
  ...gapsFromSource(requiredText(required.surfaceGaps)),
  contractMethods: parseContractSources(required),
  desktopExemptions: parseDesktopConfirmationExemptions(
    requiredText(required.desktopBridge),
  ),
  desktopMethods: parseDesktopReviewedMethods(
    requiredText(required.desktopBridge),
  ),
  featureOperations: [...required.features, ...required.operationFiles].flatMap(
    (source) => parseFeatureOperations(requiredText(source)),
  ),
  nodeFeatureHandlers: parseNodeFeatureHandlers(
    requiredText(required.nodeFeatureHandlers),
  ),
  operationRegistrationFindings: inspectOperationRegistration(
    pathedTexts(required.operationFiles),
    new Map(pathedTexts(required.features)),
  ),
  protocolMethods: parseProtocolMethods(requiredText(required.methods)),
  ...sdkFromSources(required),
  streamOperations: parseStreamOperationIds(requiredText(required.methods)),
  voiceToolBindings: parseVoiceToolBindings(requiredText(required.voicePolicy)),
});

/** @param {ParsedSources} parsed @param {SnapshotDrift} snapshot */
const catalogFromParsed = (parsed, snapshot) => ({
  compactFiles: snapshot.compactFiles,
  compactSources: {},
  contractMethods: parsed.contractMethods,
  desktopExemptions: parsed.desktopExemptions,
  desktopMethods: parsed.desktopMethods,
  featureOperations: parsed.featureOperations,
  gapReasons: parsed.gapReasons,
  helpRows: parsed.helpRows,
  inventory: parsed.inventory,
  nodeFeatureHandlers: parsed.nodeFeatureHandlers,
  protocolMethods: parsed.protocolMethods,
  sdkOperations: parsed.sdkOperations,
  streamInventory: parsed.streamInventory,
  streamOperations: parsed.streamOperations,
  surfaceGaps: parsed.surfaceGaps,
  voiceToolBindings: parsed.voiceToolBindings,
});

/** @param {ParsedSources} parsed */
const loadedParseFindings = (parsed) => [
  ...parsed.operationRegistrationFindings,
  ...parsed.sdkClientFindings,
  ...parseFailureFindings({
    help: parsed.helpRows,
    inventory: parsed.inventory,
    protocol: parsed.protocolMethods,
    sdk: parsed.sdkOperations,
  }),
  ...emptyParseFinding(
    "Desktop reviewed methods",
    parsed.desktopMethods.length,
  ),
  ...emptyParseFinding("feature operations", parsed.featureOperations.length),
  ...emptyParseFinding("surface gap reasons", parsed.gapReasons.length),
  ...emptyParseFinding("agent tool gap kinds", parsed.agentToolGapKinds.length),
  ...emptyParseFinding(
    "Node feature handlers",
    parsed.nodeFeatureHandlers.length,
  ),
  ...emptyParseFinding("voice tool bindings", parsed.voiceToolBindings.length),
  ...emptyParseFinding("CLI stream inventory", parsed.streamInventory.length),
  ...emptyParseFinding(
    "Node API stream operations",
    parsed.streamOperations.length,
  ),
];

/** @param {ParsedSources} parsed @param {SnapshotDrift} snapshot @param {string} root */
const loadedFindings = (parsed, snapshot, root) => {
  const cases = buildRegistryCases(
    parsed.helpRows,
    parsed.inventory,
    parsed.streamInventory,
  );
  const catalog = {
    ...catalogFromParsed(parsed, snapshot),
    compactSources: loadCompactSources(root),
  };
  return {
    cases,
    findings: [
      ...loadedParseFindings(parsed),
      ...inspectSourceAgreement(catalog),
      ...inspectLockedInvariants(cases),
      ...snapshot.findings,
      ...snapshot.snapshotFindings,
    ],
  };
};

/**
 * The surface rows, and what the web's placements say about them (B1, B2).
 * @param {ParsedSources} parsed
 * @param {WebPlacements} placements
 */
const inspectWebSurface = (parsed, placements) => {
  const operations = buildSurfaceOperations(
    parsed.featureOperations,
    parsed.inventory,
    parsed.surfaceGaps,
  );
  return {
    findings: inspectWebCliUsage(placements, [
      ...operations.flatMap((row) =>
        row.cliUsages.length === 0 ? [] : [row.operationId],
      ),
      ...parsed.streamInventory.map((row) => row.operationId),
    ]),
    notices: placements === "absent" ? [WEB_PLACEMENTS_ABSENT_NOTICE] : [],
    operations,
    warnings: inspectWebSdkMethods(placements, operations),
  };
};

/** G1 on both gap tables. @param {ParsedSources} parsed @param {string} today */
const gapReviewFindings = (parsed, today) => [
  ...inspectAgentToolGapKinds(parsed.agentToolGaps, parsed.agentToolGapKinds),
  ...inspectGapKindPolicies(
    parsed.surfaceGapKinds,
    "MAIA_SURFACE_GAP_KINDS",
    today,
  ),
  ...inspectGapKindPolicies(
    parsed.agentToolGapKinds,
    "MAIA_AGENT_TOOL_GAP_KINDS",
    today,
  ),
];

/**
 * @param {Readonly<{
 *   placements: WebPlacements;
 *   required: RegistrySources;
 *   root: string;
 *   snapshot: SnapshotDrift;
 *   today: string;
 * }>} input
 */
const inspectLoadedRegistry = ({
  placements,
  required,
  root,
  snapshot,
  today,
}) => {
  const parsed = parseLoadedSources(required);
  const loaded = loadedFindings(parsed, snapshot, root);
  const surface = inspectWebSurface(parsed, placements);
  return finishInspection({
    cases: loaded.cases,
    findings: [
      ...loaded.findings,
      ...surface.findings,
      ...inspectAgentToolGaps(parsed.featureOperations, parsed.agentToolGaps),
      ...gapReviewFindings(parsed, today),
    ],
    helpRows: parsed.helpRows,
    notices: surface.notices,
    operations: surface.operations,
    voiceToolBindings: parsed.voiceToolBindings,
    warnings: surface.warnings,
  });
};

/**
 * @param {Readonly<{ placements?: WebPlacements; root?: string; today?: string }>} [options] `placements` defaults to the root's web placements file and `today` to the current UTC day
 * @returns {Readonly<{ findings: ReadonlyArray<string>; report: RegistryParityReport }>}
 */
export const inspectRegistryParity = ({
  root = repositoryRoot,
  placements = readWebPlacements(root),
  today = new Date().toISOString().slice(0, 10),
} = {}) => {
  const required = loadRegistrySources(root);
  const requiredFindings = requiredSourceFindings(required);
  const snapshot = inspectSnapshotDrift(root);
  if (requiredFindings.length > 0 || !sourcesAreComplete(required)) {
    return finishInspection({
      cases: [],
      findings: [
        ...requiredFindings,
        ...snapshot.findings,
        ...snapshot.snapshotFindings,
      ],
      helpRows: [],
      voiceToolBindings: [],
    });
  }
  return inspectLoadedRegistry({
    placements,
    required,
    root,
    snapshot,
    today,
  });
};

/**
 * @param {RegistryParityReport} report
 * @param {boolean} includeCases
 */
export const serializeRegistryParityReport = (report, includeCases) => {
  const payload = includeCases
    ? report
    : {
        findingCount: report.findingCount,
        findings: report.findings,
        helpCandidateCount: report.helpCandidateCount,
        helpFamilyCount: report.helpFamilyCount,
        helpImplementedCount: report.helpImplementedCount,
        helpImplementedIsAgentsImplemented:
          report.helpImplementedIsAgentsImplemented,
        helpUsageCount: report.helpUsageCount,
        notices: report.notices,
        ok: report.ok,
        schemaVersion: report.schemaVersion,
        turnInterruptPublic: report.turnInterruptPublic,
        turnOmittedFromHelp: report.turnOmittedFromHelp,
        voiceToolActions: report.voiceToolActions,
        warnings: report.warnings,
        winClaim: report.winClaim,
      };
  return `${JSON.stringify(payload)}\n`;
};

/**
 * @param {ReadonlyArray<string>} flags
 * @returns {Readonly<{ includeCases: boolean }> | false}
 */
export const parseRegistryParityArgv = (flags) => {
  if (flags.length > MAXIMUM_ARGV) return false;
  const [flag] = flags;
  if (flag === undefined) return { includeCases: false };
  if (Buffer.byteLength(flag, "utf8") > MAXIMUM_FLAG_BYTES) return false;
  return flag === "--inventory" ? { includeCases: true } : false;
};

/**
 * The lines beside the findings: what the check skipped and what it warns
 * about. Neither changes the exit code.
 * @param {Pick<RegistryParityReport, "notices" | "warnings">} report
 * @returns {ReadonlyArray<string>}
 */
export const registryParityDiagnostics = (report) => [
  ...report.notices.map((notice) => `notice: ${notice}`),
  ...report.warnings.map((warning) => `warning: ${warning}`),
];

const run = () => {
  const parsed = parseRegistryParityArgv(process.argv.slice(2));
  if (parsed === false) {
    console.error(USAGE_COMMAND);
    process.exitCode = 1;
    return;
  }
  const { findings, report } = inspectRegistryParity();
  const encoded = serializeRegistryParityReport(report, parsed.includeCases);
  const ceiling = parsed.includeCases
    ? MAXIMUM_INVENTORY_OUTPUT_BYTES
    : MAXIMUM_OUTPUT_BYTES;
  if (Buffer.byteLength(encoded, "utf8") > ceiling) {
    console.error("registry-parity output exceeded the byte bound");
    process.exitCode = 1;
    return;
  }
  process.stdout.write(encoded);
  [...registryParityDiagnostics(report), ...findings].forEach((line) => {
    console.error(line);
  });
  if (findings.length > 0) process.exitCode = 1;
};

if (isDirectRun(import.meta.url)) {
  try {
    run();
  } catch {
    console.error(
      "registry parity failed safely; retry in a stable, readable checkout",
    );
    process.exitCode = 1;
  }
}
