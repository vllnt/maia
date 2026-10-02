import { Buffer } from "node:buffer";
import console from "node:console";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import process from "node:process";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";

export const REGISTRY_PARITY_SCHEMA_VERSION = "maia.registry-parity/v2";
export const EXPECTED_HELP_USAGE_COUNT = 165;
export const EXPECTED_HELP_IMPLEMENTED_COUNT = 24;
export const EXPECTED_HELP_CANDIDATE_COUNT = 141;
export const EXPECTED_HELP_FAMILY_COUNT = 29;
export const EXPECTED_REGISTRY_DIGEST =
  "sha256:ac6c8a744e1e93741abe513394f9d6e2b7e40e18d5d48542699b40e0f1fcc09f";
export const MAXIMUM_SOURCE_BYTES = 256 * 1024;
export const MAXIMUM_SCAN_FILE_BYTES = 256 * 1024;
const MAXIMUM_AREA_README_BYTES = 2 * 1024 * 1024;
const MAXIMUM_SCAN_FILES = 4000;
const MAXIMUM_SCAN_TOTAL_BYTES = 32 * 1024 * 1024;
const MAXIMUM_OUTPUT_BYTES = 64 * 1024;
const MAXIMUM_INVENTORY_OUTPUT_BYTES = 256 * 1024;
const MAXIMUM_ARGV = 1;
export const MAXIMUM_FLAG_BYTES = 16;

const TERMINAL_FENCE_SUFFIX_PATTERN =
  /const terminalFencedUsage = \(prefix: string\): string =>\s*`\$\{prefix\}([^`]+)`/u;
const STRING_CONSTANT_PATTERN =
  /const\s+([A-Za-z][A-Za-z0-9]*)\s*=\s*"([^"]*)";/gu;

const CLASSIFICATIONS = [
  "callable_foundation",
  "callable_source_candidate_release_disabled",
  "desktop_lifecycle_owner_only",
  "internal_test_only_source_candidate_release_disabled",
  "unavailable_protocol_only",
];

const SOURCE_PATHS = {
  compactAggregate: "apps/cli/src/orchestration/output/compact-aggregate.ts",
  compactReceipt: "apps/cli/src/command-receipt/compact-list.ts",
  compactRunList: "apps/cli/src/orchestration/output/compact-run-list.ts",
  compactStatus: "apps/cli/src/status/output/compact.ts",
  compactTerminal: "apps/cli/src/terminal/output/compact-list.ts",
  contract: "packages/protocol/src/local-node/contract.ts",
  desktopBridge: "apps/desktop/src-tauri/src/node_methods.rs",
  help: "apps/cli/src/command-line/help.ts",
  inventory: "apps/cli/src/testing/node-operation-registry.ts",
  methods: "packages/protocol/src/local-node/node-api/methods.ts",
  nodeFeatureHandlers: "services/node/src/application/feature-handlers.ts",
  sdk: "packages/sdk/src/client/local-node-client.ts",
  sdkAgentPermission: "packages/sdk/src/agent-permission/agent-permission.ts",
  sdkApproval: "packages/sdk/src/approval/approval.ts",
  sdkConnection: "packages/sdk/src/connection/connection.ts",
  sdkContainer: "packages/sdk/src/container/container.ts",
  sdkDiscovery: "packages/sdk/src/discovery/discovery.ts",
  sdkFeatureBindings: "packages/sdk/src/feature-bindings/feature-bindings.ts",
  sdkHold: "packages/sdk/src/hold/hold.ts",
  sdkInteraction: "packages/sdk/src/interaction/interaction.ts",
  sdkPortLease: "packages/sdk/src/port-lease/port-lease.ts",
  sdkPresentation: "packages/sdk/src/presentation/client.ts",
  sdkProjectGuard: "packages/sdk/src/project-guard/project-guard.ts",
  sdkProjectWorkspace:
    "packages/sdk/src/project-workspace/project-workspace.ts",
  sdkProviderPool: "packages/sdk/src/provider-pool/provider-pool.ts",
  sdkRelocation: "packages/sdk/src/execution/relocation.ts",
  sdkRemoteNode: "packages/sdk/src/remote-node/remote-node.ts",
  sdkRunLedger: "packages/sdk/src/run-ledger/run-ledger.ts",
  sdkSessionMailbox: "packages/sdk/src/session/mailbox.ts",
  sdkVoiceManagedTurn: "packages/sdk/src/voice/managed-turn.ts",
  sdkVoiceOrchestrator: "packages/sdk/src/voice/orchestrator.ts",
  sdkVoicePiRelay: "packages/sdk/src/voice/pi-relay.ts",
  voicePolicy: "packages/protocol/src/voice/policy.ts",
};

/** Every compile-time feature descriptor source of the protocol registry. */
const FEATURE_SOURCE_PATHS = [
  "packages/protocol/src/voice/feature.ts",
  "packages/protocol/src/container/portfolio-feature.ts",
  "packages/protocol/src/feature/catalog/session.ts",
  "packages/protocol/src/feature/catalog/receipt.ts",
  "packages/protocol/src/feature/catalog/project-workspace.ts",
  "packages/protocol/src/feature/catalog/connection.ts",
  "packages/protocol/src/feature/catalog/interaction.ts",
  "packages/protocol/src/feature/catalog/approval.ts",
  "packages/protocol/src/feature/catalog/run.ts",
  "packages/protocol/src/feature/catalog/presentation.ts",
  "packages/protocol/src/feature/catalog/terminal.ts",
  "packages/protocol/src/feature/catalog/discovery.ts",
  "packages/protocol/src/feature/catalog/remote-node.ts",
];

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

const SCAN_ROOTS = [".github", "apps", "packages", "scripts", "services"];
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
  ".test-dist",
  "coverage",
  "dist",
  "node_modules",
  "playwright-report",
  "target",
  "test-results",
]);
const AREA_README_RELATIVE = new Set([
  "apps/README.md",
  "packages/README.md",
  "services/README.md",
]);
const SCAN_SKIP_RELATIVE = new Set([
  "scripts/quality/registry-parity.mjs",
  "scripts/quality/registry-parity.test.mjs",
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
 *   agent: string | false;
 *   cli: string | false;
 *   desktop: string | false;
 *   method: string;
 *   mobile: string | false;
 *   nodeHandler: string;
 *   releaseQualified: boolean;
 *   risk: string;
 *   sdkClient: string;
 *   sdkOperation: string;
 *   voice: boolean;
 * }>} FeatureOperation
 */

/**
 * @typedef {Readonly<{
 *   client: string;
 *   method: string;
 *   operation: string;
 * }>} SdkFeatureBinding
 */

/**
 * @typedef {Readonly<{
 *   method: string;
 *   risk: string;
 * }>} DesktopMethod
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
 *   ok: boolean;
 *   registryDigest: string;
 *   schemaVersion: string;
 *   turnInterruptPublic: boolean;
 *   turnOmittedFromHelp: boolean;
 *   voiceToolActions: ReadonlyArray<string>;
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

/**
 * @typedef {Readonly<{
 *   contract: RequiredSource;
 *   desktopBridge: RequiredSource;
 *   features: ReadonlyArray<RequiredSource>;
 *   help: RequiredSource;
 *   inventory: RequiredSource;
 *   methods: RequiredSource;
 *   nodeFeatureHandlers: RequiredSource;
 *   sdk: RequiredSource;
 *   sdkAgentPermission: RequiredSource;
 *   sdkApproval: RequiredSource;
 *   sdkContainer: RequiredSource;
 *   sdkConnection: RequiredSource;
 *   sdkDiscovery: RequiredSource;
 *   sdkHold: RequiredSource;
 *   sdkInteraction: RequiredSource;
 *   sdkPortLease: RequiredSource;
 *   sdkProjectGuard: RequiredSource;
 *   sdkRemoteNode: RequiredSource;
 *   sdkRunLedger: RequiredSource;
 *   sdkPresentation: RequiredSource;
 *   sdkFeatureBindings: RequiredSource;
 *   sdkProjectWorkspace: RequiredSource;
 *   sdkProviderPool: RequiredSource;
 *   sdkRelocation: RequiredSource;
 *   sdkSessionMailbox: RequiredSource;
 *   sdkVoiceManagedTurn: RequiredSource;
 *   sdkVoiceOrchestrator: RequiredSource;
 *   sdkVoicePiRelay: RequiredSource;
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
 *   helpRows: ReadonlyArray<HelpUsageRow>;
 *   inventory: ReadonlyArray<InventoryRow>;
 *   nodeFeatureHandlers: ReadonlyArray<string>;
 *   protocolMethods: ReadonlyArray<string>;
 *   sdkFeatureBindings: ReadonlyArray<SdkFeatureBinding>;
 *   sdkOperations: ReadonlyArray<string>;
 *   streamInventory?: ReadonlyArray<StreamInventoryRow>;
 *   streamOperations?: ReadonlyArray<string>;
 *   voiceToolBindings: ReadonlyArray<VoiceToolBinding>;
 * }>} CatalogSources
 */

/**
 * @typedef {Readonly<{
 *   cases: ReadonlyArray<RegistryParityCase>;
 *   digest: string;
 *   families: ReadonlyArray<string>;
 *   findings: ReadonlyArray<string>;
 *   helpRows: ReadonlyArray<HelpUsageRow>;
 *   voiceToolBindings: ReadonlyArray<VoiceToolBinding>;
 * }>} InspectionInput
 */

/**
 * @typedef {Readonly<{
 *   contractMethods: ReadonlyArray<string>;
 *   desktopExemptions: ReadonlyArray<string> | false;
 *   desktopMethods: ReadonlyArray<DesktopMethod>;
 *   families: ReadonlyArray<string>;
 *   featureOperations: ReadonlyArray<FeatureOperation>;
 *   helpRows: ReadonlyArray<HelpUsageRow>;
 *   inventory: ReadonlyArray<InventoryRow>;
 *   nodeFeatureHandlers: ReadonlyArray<string>;
 *   protocolMethods: ReadonlyArray<string>;
 *   sdkFeatureBindings: ReadonlyArray<SdkFeatureBinding>;
 *   sdkOperations: ReadonlyArray<string>;
 *   streamInventory: ReadonlyArray<StreamInventoryRow>;
 *   streamOperations: ReadonlyArray<string>;
 *   voiceToolBindings: ReadonlyArray<VoiceToolBinding>;
 * }>} ParsedSources
 */

/** @param {string} root @param {string} path */
const absolutePath = (root, path) => resolve(root, ...path.split("/"));

/**
 * @param {string} source
 * @returns {Map<string, string>}
 */
const parseStringConstants = (source) =>
  new Map(
    [...source.matchAll(STRING_CONSTANT_PATTERN)].flatMap((match) =>
      match[1] === undefined || match[2] === undefined
        ? []
        : [[match[1], match[2]]],
    ),
  );

/**
 * @param {string} template
 * @param {ReadonlyMap<string, string>} constants
 * @returns {string | false}
 */
const expandStaticTemplate = (template, constants) => {
  let complete = true;
  const expanded = template.replaceAll(
    /\$\{([A-Za-z][A-Za-z0-9]*)\}/gu,
    (_match, name) => {
      if (typeof name !== "string") {
        complete = false;
        return "";
      }
      const value = constants.get(name);
      if (value === undefined) complete = false;
      return value ?? "";
    },
  );
  return complete && !expanded.includes("${") ? expanded : false;
};

/**
 * @param {string} source
 * @returns {string | false}
 */
export const parseTerminalFenceSuffix = (source) => {
  const match = TERMINAL_FENCE_SUFFIX_PATTERN.exec(source);
  const suffix = match?.[1];
  if (suffix === undefined || suffix.length === 0) return false;
  return expandStaticTemplate(suffix, parseStringConstants(source));
};

/**
 * @param {string} helpSource
 * @param {string} inventorySource
 * @returns {ReadonlyArray<string>}
 */
export const inspectTerminalFenceSuffixes = (helpSource, inventorySource) => {
  const helpSuffix = parseTerminalFenceSuffix(helpSource);
  const inventorySuffix = parseTerminalFenceSuffix(inventorySource);
  return [
    ...(helpSuffix === false
      ? ["terminal fence suffix could not be parsed from help source"]
      : []),
    ...(inventorySuffix === false
      ? ["terminal fence suffix could not be parsed from CLI inventory"]
      : []),
    ...(helpSuffix !== false &&
    inventorySuffix !== false &&
    helpSuffix !== inventorySuffix
      ? ["terminal fence suffix drifted between help and inventory"]
      : []),
  ];
};

/** @param {string} usage @param {string} suffix */
const expandFencedUsage = (usage, suffix) => `${usage}${suffix}`;

/** @param {readonly string[]} usages */
const createHelpRegistryDigest = (usages) =>
  `sha256:${createHash("sha256").update(usages.join("\n")).digest("hex")}`;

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
 * @param {string} source
 * @returns {ReadonlyArray<string>}
 */
export const parseContractMethods = (source) =>
  quotedMatches(source, /LocalNodeRequest<\s*"([a-z][a-z0-9.-]*)"/gu);

/**
 * @param {string} source
 * @returns {ReadonlyArray<string>}
 */
export const parseHelpFamilyNames = (source) => {
  const block =
    /export const HELP_FAMILY_NAMES = \[([\s\S]*?)\] as const/u.exec(source);
  return block === null ? [] : quotedMatches(block[1] ?? "", /"([a-z]+)"/gu);
};

/**
 * @param {string | undefined} fenced
 * @param {string | undefined} plain
 * @param {string | false} suffix
 */
const expandUsagePrefix = (fenced, plain, suffix) => {
  if (fenced !== undefined) {
    return suffix === false ? false : expandFencedUsage(fenced, suffix);
  }
  if (plain !== undefined) return plain;
  return false;
};

/**
 * @param {RegExpMatchArray} match
 * @param {ReadonlyMap<string, string>} constants
 * @param {string | false} suffix
 * @returns {string | false}
 */
const parseTupleUsage = (match, constants, suffix) => {
  const template = match[5];
  const expanded =
    template === undefined
      ? undefined
      : expandStaticTemplate(template, constants);
  return expanded === false
    ? false
    : expandUsagePrefix(match[3], match[4] ?? expanded, suffix);
};

/**
 * @param {string} tail
 * @param {string} nodePrefix
 * @param {string} dependencyFreePrefix
 */
const formatTupleHelpUsage = (tail, nodePrefix, dependencyFreePrefix) => {
  if (tail.startsWith("agent ")) return `maia ${tail}`;
  return `${
    tail === "recovery" || tail === "version"
      ? dependencyFreePrefix
      : nodePrefix
  }${tail}`;
};

/**
 * @param {string} source
 * @param {string | false} suffix
 * @returns {ReadonlyArray<HelpUsageRow>}
 */
const parseTupleHelpUsageRows = (source, suffix) => {
  const families = parseHelpFamilyNames(source);
  const constants = parseStringConstants(source);
  const nodePrefix = constants.get("usagePrefix");
  if (nodePrefix === undefined) return [];
  const dependencyFreePrefix =
    constants.get("dependencyFreeUsagePrefix") ?? nodePrefix;
  const pattern =
    /\[\s*(implemented|candidate),\s*(\d+),\s*(?:terminalFencedUsage\(\s*"([^"]+)"\s*,?\s*\)|"([^"]+)"|`([^`]+)`)\s*,?\s*\]/gu;
  return [...source.matchAll(pattern)].flatMap((match) => {
    const family = families[Number(match[2])];
    const tail = parseTupleUsage(match, constants, suffix);
    if (family === undefined || tail === false) return [];
    /** @type {"implemented" | "source_implemented_candidate"} */
    const availability =
      match[1] === "implemented"
        ? "implemented"
        : "source_implemented_candidate";
    return [
      {
        availability,
        family,
        usage: formatTupleHelpUsage(tail, nodePrefix, dependencyFreePrefix),
      },
    ];
  });
};

/**
 * @param {string} source
 * @returns {ReadonlyArray<HelpUsageRow>}
 */
export const parseHelpUsageRows = (source) => {
  const suffix = parseTerminalFenceSuffix(source);
  const pattern =
    /\{\s*availability:\s*"(implemented|source_implemented_candidate)",\s*family:\s*"([a-z]+)",\s*usage:\s*(?:terminalFencedUsage\(\s*"([^"]+)"\s*,?\s*\)|"([^"]+)")\s*,?\s*\}/gu;
  const objectRows = [...source.matchAll(pattern)].flatMap((match) => {
    const availability = match[1];
    const family = match[2];
    const usage = expandUsagePrefix(match[3], match[4], suffix);
    if (
      (availability !== "implemented" &&
        availability !== "source_implemented_candidate") ||
      family === undefined ||
      usage === false
    ) {
      return [];
    }
    /** @type {HelpUsageRow} */
    const row = {
      availability,
      family,
      usage,
    };
    return [row];
  });
  return [...objectRows, ...parseTupleHelpUsageRows(source, suffix)];
};

/**
 * @param {RegExpMatchArray} match
 * @param {string | false} suffix
 * @returns {ReadonlyArray<InventoryRow>}
 */
const parseInventoryMatch = (match, suffix) => {
  const indexToken = match[1];
  const method = match[2];
  if (indexToken === undefined || method === undefined) return [];
  const index = Number(indexToken);
  const classification = CLASSIFICATIONS[index];
  if (!Number.isInteger(index) || classification === undefined) return [];
  /** @type {InventoryRow} */
  const row = {
    classification,
    method,
    sdkOperation: match[3] ?? false,
    usage: expandUsagePrefix(match[4], match[5], suffix),
  };
  const additional =
    match[7] === undefined
      ? [match[6]].filter((usage) => usage !== undefined)
      : quotedMatches(match[7], /"([^"]+)"/gu);
  return [row, ...additional.map((usage) => ({ ...row, usage }))];
};

/**
 * @param {string} source
 * @returns {ReadonlyArray<InventoryRow>}
 */
export const parseCliInventory = (source) => {
  const block =
    /const inventoryRows = \[([\s\S]*?)\] as const satisfies readonly InventoryRow\[\]/u.exec(
      source,
    );
  if (block === null) return [];
  const suffix = parseTerminalFenceSuffix(source);
  const pattern =
    /\[\s*([0-4])\s*,\s*"([a-z][a-z0-9.-]*)"(?:\s*,\s*"([A-Za-z][A-Za-z0-9]*)"(?:\s*,\s*(?:terminalFencedUsage\(\s*"([^"]+)"\s*,?\s*\)|"([^"]+)")(?:\s*,\s*(?:"([^"]+)"|\[((?:\s*"[^"]+"\s*,?)+)\s*\]))?)?)?\s*,?\s*\]/gu;
  return [...(block[1] ?? "").matchAll(pattern)].flatMap((match) =>
    parseInventoryMatch(match, suffix),
  );
};

/**
 * @typedef {Readonly<{
 *   operationId: string;
 *   sdkStream: string;
 *   usage: string;
 * }>} StreamInventoryRow
 */

/**
 * CLI commands of Node stream operations: `[operation, SDK stream, usage]`.
 * @param {string} source
 * @returns {ReadonlyArray<StreamInventoryRow>}
 */
export const parseCliStreamInventory = (source) => {
  const block =
    /const streamInventoryRows = \[([\s\S]*?)\] as const satisfies readonly StreamInventoryRow\[\]/u.exec(
      source,
    );
  if (block === null) return [];
  const pattern =
    /\[\s*"([a-z][a-z0-9.-]*)"\s*,\s*"([A-Za-z][A-Za-z0-9]*)"\s*,\s*"([^"]+)"\s*,?\s*\]/gu;
  return [...(block[1] ?? "").matchAll(pattern)].flatMap((match) =>
    match[1] === undefined || match[2] === undefined || match[3] === undefined
      ? []
      : [{ operationId: match[1], sdkStream: match[2], usage: match[3] }],
  );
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

/**
 * @param {string} source
 * @returns {false | Pick<FeatureOperation, "agent" | "cli" | "desktop" | "mobile" | "voice">}
 */
const parseFeatureProjections = (source) => {
  const agent = parseFeatureProjection(source, "agent");
  const cli = parseFeatureProjection(source, "cli");
  const desktop = parseFeatureProjection(source, "desktop");
  const mobile = parseFeatureProjection(source, "mobile");
  const voice = parseFeatureVoiceProjection(source);
  if (
    agent === undefined ||
    cli === undefined ||
    desktop === undefined ||
    mobile === undefined ||
    voice === undefined
  )
    return false;
  return { agent, cli, desktop, mobile, voice };
};

/** @param {string} source */
const parseFeatureRisk = (source) =>
  /\brisk:\s*"(read|reversible|consequential|destructive)"/u.exec(source)?.[1];

/** @param {string} source */
const parseFeatureSdk = (source) => {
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
      method,
      nodeHandler: fields.nodeHandler,
      releaseQualified: fields.releaseQualified === "true",
      risk: fields.risk,
      sdkClient: fields.sdkClient,
      sdkOperation: fields.sdkOperation,
    },
  ];
};

/**
 * @param {string} source
 * @returns {ReadonlyArray<FeatureOperation>}
 */
export const parseFeatureOperations = (source) => {
  const block =
    /export const [A-Z][A-Z_]*_FEATURE_OPERATIONS = \[([\s\S]*?)\] as const satisfies readonly MaiaFeatureOperationDescriptor\[\];/u.exec(
      stripSourceComments(source),
    );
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
 * @param {string} source
 * @returns {ReadonlyArray<SdkFeatureBinding>}
 */
export const parseSdkFeatureBindings = (source) => {
  const block =
    /export const SDK_FEATURE_BINDINGS = \[([\s\S]*?)\] as const satisfies readonly RegisteredFeatureSdkBinding\[\];/u.exec(
      stripSourceComments(source),
    );
  if (block === null) return [];
  return [
    ...(block[1] ?? "").matchAll(
      /\{\s*client:\s*"([a-z][a-z0-9-]*)",\s*method:\s*"([a-z][a-z0-9.-]*)",\s*operation:\s*"([A-Za-z][A-Za-z0-9]*)",?\s*\}/gu,
    ),
  ].flatMap((match) =>
    match[1] === undefined || match[2] === undefined || match[3] === undefined
      ? []
      : [{ client: match[1], method: match[2], operation: match[3] }],
  );
};

/** @param {string} source @returns {ReadonlyArray<string>} */
export const parseNodeFeatureHandlers = (source) => {
  const block =
    /export const NODE_FEATURE_HANDLERS = \{([\s\S]*?)\} as const satisfies Record<MaiaFeatureNodeHandler, unknown>;/u.exec(
      stripSourceComments(source),
    );
  return block === null
    ? []
    : quotedMatches(block[1] ?? "", /\b([a-z][A-Za-z0-9]*):\s*[A-Za-z]/gu);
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
  usage === "maia [--json] version" ||
  usage === "maia [--json] recovery" ||
  usage === "maia [--json] [--profile <name>] mcp [--worker]" ||
  usage.startsWith("maia [--json] [--profile <name>] login") ||
  usage.startsWith("maia agent");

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

/** @param {FeatureOperation} operation @param {InventoryRow | undefined} inventory */
const featureCliClassificationMatches = (operation, inventory) =>
  operation.cli === false
    ? inventory?.classification ===
      "internal_test_only_source_candidate_release_disabled"
    : CALLABLE_CLI_CLASSIFICATIONS.has(inventory?.classification ?? "");

/** @param {FeatureOperation} operation @param {InventoryRow | undefined} inventory */
const featureCliProjectionMatches = (operation, inventory) =>
  operation.cli === false
    ? inventory?.usage === false
    : inventory?.usage === operation.cli;

/**
 * @param {Readonly<{
 *   hasVoiceBinding: boolean;
 *   inventory: InventoryRow | undefined;
 *   operation: FeatureOperation;
 *   sdk: SdkFeatureBinding | undefined;
 *   sources: CatalogSources;
 * }>} input
 * @returns {ReadonlyArray<readonly [boolean, string]>}
 */
const featureOperationChecks = ({
  hasVoiceBinding,
  inventory,
  operation,
  sdk,
  sources,
}) => [
  [sources.protocolMethods.includes(operation.method), "protocol method"],
  [sources.sdkOperations.includes(operation.sdkOperation), "SDK operation"],
  [sdk?.client === operation.sdkClient, "SDK client binding"],
  [sdk?.operation === operation.sdkOperation, "SDK operation binding"],
  [inventory?.sdkOperation === operation.sdkOperation, "CLI inventory"],
  [featureCliClassificationMatches(operation, inventory), "CLI classification"],
  [featureCliProjectionMatches(operation, inventory), "CLI projection"],
  [operation.voice === hasVoiceBinding, "voice projection"],
  [operation.agent === false, "Agent denial"],
  [operation.mobile === false, "mobile denial"],
  [!operation.releaseQualified, "release qualification denial"],
];

/** @param {CatalogSources} sources @param {FeatureOperation} operation */
const inspectFeatureOperation = (sources, operation) => {
  const inventory = sources.inventory.find(
    ({ method }) => method === operation.method,
  );
  const sdk = sources.sdkFeatureBindings.find(
    ({ method }) => method === operation.method,
  );
  const hasVoice = sources.voiceToolBindings.some(
    ({ method }) => method === operation.method,
  );
  return featureOperationChecks({
    hasVoiceBinding: hasVoice,
    inventory,
    operation,
    sdk,
    sources,
  }).flatMap(([matches, label]) =>
    matches
      ? []
      : [`feature registry ${label} drifted for ${operation.method}`],
  );
};

/** @param {CatalogSources} sources */
const inspectFeatureSdkCatalog = (sources) => {
  const registered = sources.featureOperations.map(({ method }) => method);
  const bound = sources.sdkFeatureBindings.map(({ method }) => method);
  return [
    ...inspectPair("feature registry SDK binding catalog", registered, bound),
    ...inspectPair("SDK feature binding catalog", bound, registered),
  ];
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

/** @param {CatalogSources} sources */
const inspectFeatureRegistry = (sources) => {
  const methods = sources.featureOperations.map(({ method }) => method);
  return [
    ...(new Set(methods).size === methods.length
      ? []
      : ["feature registry operation methods are not unique"]),
    ...inspectFeatureSdkCatalog(sources),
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

/** @param {CatalogSources} sources */
const inspectCatalogPairs = (sources) => [
  ...inspectMethodPairs(sources),
  ...inspectUsagePairs(sources),
  ...inspectStreamInventory(sources),
  ...inspectVoiceToolBindings(sources),
  ...inspectFeatureRegistry(sources),
];

/** @param {CatalogSources} sources */
const inspectSourceAgreement = (sources) => [
  ...inspectCatalogPairs(sources),
  ...inspectCompactFiles(sources.compactFiles, sources.compactSources),
];

/** @param {string} label @param {number} actual @param {number} expected */
const countFinding = (label, actual, expected) =>
  actual === expected
    ? []
    : [`${label} is ${String(actual)}, expected ${String(expected)}`];

/**
 * @param {ReadonlyArray<RegistryParityCase>} helpCases
 * @param {ReadonlyArray<string>} families
 */
const inspectHelpFamilyRules = (helpCases, families) => [
  ...countFinding(
    "help family count",
    families.length,
    EXPECTED_HELP_FAMILY_COUNT,
  ),
  ...(families.includes("help")
    ? []
    : ["classified help index is missing the help family"]),
  ...(helpCases.some((entry) => entry.helpFamily === "help")
    ? ["help family must have zero usage rows"]
    : []),
];

/**
 * @param {ReadonlyArray<RegistryParityCase>} helpCases
 * @param {ReadonlyArray<string>} families
 */
const inspectHelpCounts = (helpCases, families) => {
  const implemented = helpCases.filter(
    (entry) => entry.helpAvailability === "implemented",
  );
  const candidates = helpCases.filter(
    (entry) => entry.helpAvailability === "source_implemented_candidate",
  );
  return [
    ...countFinding(
      "help usage count",
      helpCases.length,
      EXPECTED_HELP_USAGE_COUNT,
    ),
    ...countFinding(
      "help implemented count",
      implemented.length,
      EXPECTED_HELP_IMPLEMENTED_COUNT,
    ),
    ...countFinding(
      "help candidate count",
      candidates.length,
      EXPECTED_HELP_CANDIDATE_COUNT,
    ),
    ...inspectHelpFamilyRules(helpCases, families),
  ];
};

/** @param {RegistryParityCase} entry */
const isTurnMethod = (entry) =>
  typeof entry.method === "string" && entry.method.startsWith("turn.");

/** @param {RegistryParityCase} entry */
const isMisclassifiedTurnCase = (entry) =>
  entry.classification !== "callable_source_candidate_release_disabled" ||
  entry.helpAvailability !== "source_implemented_candidate" ||
  entry.helpFamily !== "turn" ||
  entry.presentation.cli !== "lossless" ||
  entry.releaseStatus !== "source_implemented_candidate";

/** @param {ReadonlyArray<RegistryParityCase>} cases */
const inspectTurnInvariants = (cases) => {
  const turnCases = cases.filter(isTurnMethod);
  const exactMethods = [
    "turn.interrupt",
    "turn.send",
    "turn.show",
    "turn.wait",
  ];
  const wrong = turnCases.filter(isMisclassifiedTurnCase);
  return [
    ...(turnCases
      .map((entry) => entry.method)
      .toSorted()
      .join("\n") === exactMethods.join("\n")
      ? []
      : ["public Turn inventory must contain interrupt, send, show, and wait"]),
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

/**
 * @param {ReadonlyArray<RegistryParityCase>} cases
 * @param {string} digest
 */
const inspectReleaseInvariants = (cases, digest) => {
  const implemented = cases.filter(
    (entry) => entry.helpAvailability === "implemented",
  );
  const labeled = implemented.filter(
    (entry) =>
      entry.releaseStatus === "help_implemented_not_agents_implemented",
  );
  return [
    ...(digest === EXPECTED_REGISTRY_DIGEST
      ? []
      : [
          `help registry digest drifted from the locked ${String(EXPECTED_HELP_USAGE_COUNT)}-row identity`,
        ]),
    ...(implemented.length === labeled.length
      ? []
      : ["help implemented rows must not claim AGENTS Implemented"]),
  ];
};

/**
 * @param {ReadonlyArray<RegistryParityCase>} cases
 * @param {ReadonlyArray<string>} families
 * @param {string} digest
 */
const inspectLockedInvariants = (cases, families, digest) => {
  // One usage may front a preview and its confirmation (maia node add).
  const helpCases = [
    ...new Map(
      cases
        .filter((entry) => entry.helpAvailability !== "omitted")
        .map((entry) => [entry.helpUsage, entry]),
    ).values(),
  ];
  return [
    ...inspectHelpCounts(helpCases, families),
    ...inspectTurnInvariants(cases),
    ...inspectReleaseInvariants(cases, digest),
  ];
};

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
  return [...stale, ...live];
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
    return SKIP_DIRECTORY_NAMES.has(input.entry.name)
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
  const rootFiles = [
    "AGENTS.md",
    "README.md",
    "ROADMAP.md",
    "llms.txt",
    "package.json",
  ];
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

/** @param {(path: string) => RequiredSource} read */
const loadSdkSources = (read) => ({
  sdk: read(SOURCE_PATHS.sdk),
  sdkAgentPermission: read(SOURCE_PATHS.sdkAgentPermission),
  sdkApproval: read(SOURCE_PATHS.sdkApproval),
  sdkConnection: read(SOURCE_PATHS.sdkConnection),
  sdkContainer: read(SOURCE_PATHS.sdkContainer),
  sdkDiscovery: read(SOURCE_PATHS.sdkDiscovery),
  sdkFeatureBindings: read(SOURCE_PATHS.sdkFeatureBindings),
  sdkHold: read(SOURCE_PATHS.sdkHold),
  sdkInteraction: read(SOURCE_PATHS.sdkInteraction),
  sdkPortLease: read(SOURCE_PATHS.sdkPortLease),
  sdkPresentation: read(SOURCE_PATHS.sdkPresentation),
  sdkProjectGuard: read(SOURCE_PATHS.sdkProjectGuard),
  sdkProjectWorkspace: read(SOURCE_PATHS.sdkProjectWorkspace),
  sdkProviderPool: read(SOURCE_PATHS.sdkProviderPool),
  sdkRelocation: read(SOURCE_PATHS.sdkRelocation),
  sdkRemoteNode: read(SOURCE_PATHS.sdkRemoteNode),
  sdkRunLedger: read(SOURCE_PATHS.sdkRunLedger),
  sdkSessionMailbox: read(SOURCE_PATHS.sdkSessionMailbox),
  sdkVoiceManagedTurn: read(SOURCE_PATHS.sdkVoiceManagedTurn),
  sdkVoiceOrchestrator: read(SOURCE_PATHS.sdkVoiceOrchestrator),
  sdkVoicePiRelay: read(SOURCE_PATHS.sdkVoicePiRelay),
});

/** @param {string} root @returns {RegistrySources} */
const loadRegistrySources = (root) => {
  const read = (/** @type {string} */ path) => readRequiredSource(root, path);
  return {
    ...loadSdkSources(read),
    contract: read(SOURCE_PATHS.contract),
    desktopBridge: read(SOURCE_PATHS.desktopBridge),
    features: FEATURE_SOURCE_PATHS.map(read),
    help: read(SOURCE_PATHS.help),
    inventory: read(SOURCE_PATHS.inventory),
    methods: read(SOURCE_PATHS.methods),
    nodeFeatureHandlers: read(SOURCE_PATHS.nodeFeatureHandlers),
    voicePolicy: read(SOURCE_PATHS.voicePolicy),
  };
};

/** @param {RegistrySources} sources */
const requiredSourceFindings = (sources) =>
  Object.values(sources)
    .flat()
    .flatMap((entry) => (entry.finding === false ? [] : [entry.finding]));

/** @param {RegistrySources} sources */
const sourcesAreComplete = (sources) =>
  sources.contract.content !== false &&
  sources.desktopBridge.content !== false &&
  sources.features.every(({ content }) => content !== false) &&
  sources.help.content !== false &&
  sources.inventory.content !== false &&
  sources.methods.content !== false &&
  sources.nodeFeatureHandlers.content !== false &&
  sources.sdk.content !== false &&
  sources.sdkAgentPermission.content !== false &&
  sources.sdkApproval.content !== false &&
  sources.sdkConnection.content !== false &&
  sources.sdkContainer.content !== false &&
  sources.sdkDiscovery.content !== false &&
  sources.sdkHold.content !== false &&
  sources.sdkInteraction.content !== false &&
  sources.sdkPortLease.content !== false &&
  sources.sdkProjectGuard.content !== false &&
  sources.sdkRemoteNode.content !== false &&
  sources.sdkRunLedger.content !== false &&
  sources.sdkPresentation.content !== false &&
  sources.sdkFeatureBindings.content !== false &&
  sources.sdkProjectWorkspace.content !== false &&
  sources.sdkProviderPool.content !== false &&
  sources.sdkRelocation.content !== false &&
  sources.sdkSessionMailbox.content !== false &&
  sources.sdkVoiceManagedTurn.content !== false &&
  sources.sdkVoiceOrchestrator.content !== false &&
  sources.sdkVoicePiRelay.content !== false &&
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
 *   families: ReadonlyArray<string>;
 *   help: ReadonlyArray<HelpUsageRow>;
 *   inventory: ReadonlyArray<InventoryRow>;
 *   protocol: ReadonlyArray<string>;
 *   sdk: ReadonlyArray<string>;
 * }>} parsed
 */
const parseFailureFindings = (parsed) => [
  ...emptyParseFinding("protocol method catalog", parsed.protocol.length),
  ...emptyParseFinding("help usage rows", parsed.help.length),
  ...emptyParseFinding("CLI operation inventory", parsed.inventory.length),
  ...emptyParseFinding("SDK LocalNodeClient", parsed.sdk.length),
  ...emptyParseFinding("help family names", parsed.families.length),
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
    helpFamilyCount: input.families.length,
    helpImplementedCount: input.helpRows.filter(
      (row) => row.availability === "implemented",
    ).length,
    helpImplementedIsAgentsImplemented: /** @type {const} */ (false),
    helpUsageCount: input.helpRows.length,
    ok: uniqueFindings.length === 0,
    registryDigest: input.digest,
    schemaVersion: REGISTRY_PARITY_SCHEMA_VERSION,
    turnInterruptPublic: hasPublicTurn(input.cases),
    turnOmittedFromHelp: !input.helpRows.some(
      (row) => row.family === "turn" || /\bturn\b/u.test(row.usage),
    ),
    voiceToolActions: input.voiceToolBindings.map((binding) => binding.action),
    winClaim: /** @type {const} */ (false),
  };
  return { findings: uniqueFindings, report };
};

/** @param {RegistrySources} required */
const parseAllSdkOperations = (required) => {
  /** @type {ReadonlyArray<readonly [RequiredSource, string]>} */
  const clients = [
    [required.sdk, "LocalNodeClient"],
    [required.sdkAgentPermission, "AgentPermissionClient"],
    [required.sdkApproval, "ApprovalClient"],
    [required.sdkConnection, "ConnectionClient"],
    [required.sdkContainer, "ContainerClient"],
    [required.sdkDiscovery, "DiscoveryClient"],
    [required.sdkHold, "HoldClient"],
    [required.sdkInteraction, "InteractionClient"],
    [required.sdkPortLease, "PortLeaseClient"],
    [required.sdkProjectGuard, "ProjectGuardClient"],
    [required.sdkRemoteNode, "RemoteNodeClient"],
    [required.sdkRunLedger, "RunLedgerClient"],
    [required.sdkPresentation, "PresentationClient"],
    [required.sdkProjectWorkspace, "ProjectWorkspaceClient"],
    [required.sdkProviderPool, "ProviderPoolClient"],
    [required.sdkRelocation, "ExecutionRelocationClient"],
    [required.sdkSessionMailbox, "SessionMailboxClient"],
    [required.sdkVoiceManagedTurn, "VoiceManagedTurnClient"],
    [required.sdkVoiceOrchestrator, "VoiceOrchestratorClient"],
    [required.sdkVoicePiRelay, "VoicePiRelayClient"],
  ];
  return clients.flatMap(([source, name]) =>
    parseSdkClientOperations(requiredText(source), name),
  );
};

/** @param {RegistrySources} required @returns {ParsedSources} */
const parseLoadedSources = (required) => ({
  contractMethods: parseContractMethods(requiredText(required.contract)),
  desktopExemptions: parseDesktopConfirmationExemptions(
    requiredText(required.desktopBridge),
  ),
  desktopMethods: parseDesktopReviewedMethods(
    requiredText(required.desktopBridge),
  ),
  families: parseHelpFamilyNames(requiredText(required.help)),
  featureOperations: required.features.flatMap((source) =>
    parseFeatureOperations(requiredText(source)),
  ),
  helpRows: parseHelpUsageRows(requiredText(required.help)),
  inventory: parseCliInventory(requiredText(required.inventory)),
  nodeFeatureHandlers: parseNodeFeatureHandlers(
    requiredText(required.nodeFeatureHandlers),
  ),
  protocolMethods: parseProtocolMethods(requiredText(required.methods)),
  sdkFeatureBindings: parseSdkFeatureBindings(
    requiredText(required.sdkFeatureBindings),
  ),
  sdkOperations: parseAllSdkOperations(required),
  streamInventory: parseCliStreamInventory(requiredText(required.inventory)),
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
  helpRows: parsed.helpRows,
  inventory: parsed.inventory,
  nodeFeatureHandlers: parsed.nodeFeatureHandlers,
  protocolMethods: parsed.protocolMethods,
  sdkFeatureBindings: parsed.sdkFeatureBindings,
  sdkOperations: parsed.sdkOperations,
  streamInventory: parsed.streamInventory,
  streamOperations: parsed.streamOperations,
  voiceToolBindings: parsed.voiceToolBindings,
});

/** @param {ParsedSources} parsed */
const loadedParseFindings = (parsed) => [
  ...parseFailureFindings({
    families: parsed.families,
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
  ...emptyParseFinding(
    "Node feature handlers",
    parsed.nodeFeatureHandlers.length,
  ),
  ...emptyParseFinding(
    "SDK feature bindings",
    parsed.sdkFeatureBindings.length,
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
  const digest = createHelpRegistryDigest(
    parsed.helpRows.map((row) => row.usage),
  );
  const catalog = {
    ...catalogFromParsed(parsed, snapshot),
    compactSources: loadCompactSources(root),
  };
  return {
    cases,
    digest,
    findings: [
      ...loadedParseFindings(parsed),
      ...inspectSourceAgreement(catalog),
      ...inspectLockedInvariants(cases, parsed.families, digest),
      ...snapshot.findings,
      ...snapshot.snapshotFindings,
    ],
  };
};

/**
 * @param {string} root
 * @param {RegistrySources} required
 * @param {SnapshotDrift} snapshot
 */
const inspectLoadedRegistry = (root, required, snapshot) => {
  const parsed = parseLoadedSources(required);
  const loaded = loadedFindings(parsed, snapshot, root);
  return finishInspection({
    cases: loaded.cases,
    digest: loaded.digest,
    families: parsed.families,
    findings: [
      ...inspectTerminalFenceSuffixes(
        requiredText(required.help),
        requiredText(required.inventory),
      ),
      ...loaded.findings,
    ],
    helpRows: parsed.helpRows,
    voiceToolBindings: parsed.voiceToolBindings,
  });
};

/**
 * @param {Readonly<{ root?: string }>} [options]
 * @returns {Readonly<{ findings: ReadonlyArray<string>; report: RegistryParityReport }>}
 */
export const inspectRegistryParity = ({ root = repositoryRoot } = {}) => {
  const required = loadRegistrySources(root);
  const requiredFindings = requiredSourceFindings(required);
  const snapshot = inspectSnapshotDrift(root);
  if (requiredFindings.length > 0 || !sourcesAreComplete(required)) {
    return finishInspection({
      cases: [],
      digest: "",
      families: [],
      findings: [
        ...requiredFindings,
        ...snapshot.findings,
        ...snapshot.snapshotFindings,
      ],
      helpRows: [],
      voiceToolBindings: [],
    });
  }
  return inspectLoadedRegistry(root, required, snapshot);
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
        ok: report.ok,
        registryDigest: report.registryDigest,
        schemaVersion: report.schemaVersion,
        turnInterruptPublic: report.turnInterruptPublic,
        turnOmittedFromHelp: report.turnOmittedFromHelp,
        voiceToolActions: report.voiceToolActions,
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
  findings.forEach((finding) => {
    console.error(finding);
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
