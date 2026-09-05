import { Buffer } from "node:buffer";
import console from "node:console";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import process from "node:process";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";

export const REGISTRY_PARITY_SCHEMA_VERSION = "maia.registry-parity/v1";
export const EXPECTED_HELP_USAGE_COUNT = 79;
export const EXPECTED_HELP_IMPLEMENTED_COUNT = 20;
export const EXPECTED_HELP_CANDIDATE_COUNT = 59;
export const EXPECTED_HELP_FAMILY_COUNT = 16;
export const EXPECTED_REGISTRY_DIGEST =
  "sha256:c122795e6e5c880dc82bf83e08ab1df298a59d6be412d608fdc353da6b729191";
export const MAXIMUM_SOURCE_BYTES = 256 * 1024;
export const MAXIMUM_SCAN_FILE_BYTES = 256 * 1024;
export const MAXIMUM_AREA_README_BYTES = 2 * 1024 * 1024;
export const MAXIMUM_SCAN_FILES = 4000;
export const MAXIMUM_SCAN_TOTAL_BYTES = 32 * 1024 * 1024;
export const MAXIMUM_OUTPUT_BYTES = 64 * 1024;
export const MAXIMUM_INVENTORY_OUTPUT_BYTES = 256 * 1024;
export const MAXIMUM_ARGV = 1;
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
  compactAggregate: "apps/cli/src/orchestration/compact-aggregate.ts",
  compactReceipt: "apps/cli/src/command-receipt/compact-list.ts",
  compactRunList: "apps/cli/src/orchestration/compact-run-list.ts",
  compactStatus: "apps/cli/src/status/compact.ts",
  compactTerminal: "apps/cli/src/terminal/compact-list.ts",
  contract: "packages/protocol/src/local-node/contract.ts",
  help: "apps/cli/src/command-line/help.ts",
  inventory: "apps/cli/src/command-line/node-operation-registry.test.ts",
  methods: "packages/protocol/src/local-node/methods.ts",
  sdk: "packages/sdk/src/index.ts",
  sdkProjectWorkspace: "packages/sdk/src/project-workspace.ts",
  sdkProviderPool: "packages/sdk/src/provider-pool.ts",
  sdkRelocation: "packages/sdk/src/execution-relocation.ts",
  sdkSessionMailbox: "packages/sdk/src/session-mailbox.ts",
  sdkVoicePiRelay: "packages/sdk/src/voice-pi-relay.ts",
};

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
 *   help: RequiredSource;
 *   inventory: RequiredSource;
 *   methods: RequiredSource;
 *   sdk: RequiredSource;
 *   sdkProjectWorkspace: RequiredSource;
 *   sdkProviderPool: RequiredSource;
 *   sdkRelocation: RequiredSource;
 *   sdkSessionMailbox: RequiredSource;
 *   sdkVoicePiRelay: RequiredSource;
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
 *   helpRows: ReadonlyArray<HelpUsageRow>;
 *   inventory: ReadonlyArray<InventoryRow>;
 *   protocolMethods: ReadonlyArray<string>;
 *   sdkOperations: ReadonlyArray<string>;
 * }>} CatalogSources
 */

/**
 * @typedef {Readonly<{
 *   cases: ReadonlyArray<RegistryParityCase>;
 *   digest: string;
 *   families: ReadonlyArray<string>;
 *   findings: ReadonlyArray<string>;
 *   helpRows: ReadonlyArray<HelpUsageRow>;
 * }>} InspectionInput
 */

/**
 * @typedef {Readonly<{
 *   contractMethods: ReadonlyArray<string>;
 *   families: ReadonlyArray<string>;
 *   helpRows: ReadonlyArray<HelpUsageRow>;
 *   inventory: ReadonlyArray<InventoryRow>;
 *   protocolMethods: ReadonlyArray<string>;
 *   sdkOperations: ReadonlyArray<string>;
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
export const expandFencedUsage = (usage, suffix) => `${usage}${suffix}`;

/** @param {readonly string[]} usages */
export const createHelpRegistryDigest = (usages) =>
  `sha256:${createHash("sha256").update(usages.join("\n")).digest("hex")}`;

/**
 * @param {string} path
 * @param {number} maximumBytes
 * @returns {string | false}
 */
export const readBoundedFile = (path, maximumBytes) => {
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

/** @param {string} source */
const stripSourceComments = (source) =>
  source.replaceAll(/\/\*[\s\S]*?\*\//gu, "").replaceAll(/\/\/[^\n]*/gu, "");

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
        /"([a-z][a-z0-9.-]*)"/gu,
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
 * @param {string} source
 * @param {string | false} suffix
 * @returns {ReadonlyArray<HelpUsageRow>}
 */
const parseTupleHelpUsageRows = (source, suffix) => {
  const families = parseHelpFamilyNames(source);
  const constants = parseStringConstants(source);
  const prefix = /const usagePrefix = "([^"]+)";/u.exec(source)?.[1] ?? false;
  if (prefix === false) return [];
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
        usage: `${prefix}${tail}`,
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
  return match[6] === undefined ? [row] : [row, { ...row, usage: match[6] }];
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
    /\[\s*([0-4])\s*,\s*"([a-z][a-z0-9.-]*)"(?:\s*,\s*"([A-Za-z][A-Za-z0-9]*)"(?:\s*,\s*(?:terminalFencedUsage\(\s*"([^"]+)"\s*,?\s*\)|"([^"]+)")(?:\s*,\s*"([^"]+)")?)?)?\s*,?\s*\]/gu;
  return [...(block[1] ?? "").matchAll(pattern)].flatMap((match) =>
    parseInventoryMatch(match, suffix),
  );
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
  usage.startsWith("maia [--json] agent");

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
  const inventoryUsages = sources.inventory.flatMap((row) =>
    row.usage === false ? [] : [row.usage],
  );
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
const inspectCatalogPairs = (sources) => [
  ...inspectMethodPairs(sources),
  ...inspectUsagePairs(sources),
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

/** @param {ReadonlyArray<RegistryParityCase>} cases */
const inspectTurnInvariants = (cases) => {
  const turnCases = cases.filter(isTurnMethod);
  const exactMethods = ["turn.interrupt", "turn.send", "turn.show"];
  const wrong = turnCases.filter(
    (entry) =>
      entry.classification !== "callable_source_candidate_release_disabled" ||
      entry.helpAvailability !== "source_implemented_candidate" ||
      entry.helpFamily !== "turn" ||
      entry.presentation.cli !== "lossless" ||
      entry.releaseStatus !== "source_implemented_candidate",
  );
  return [
    ...(turnCases
      .map((entry) => entry.method)
      .toSorted()
      .join("\n") === exactMethods.join("\n")
      ? []
      : ["public Turn inventory must contain interrupt, send, and show"]),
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
      : ["help registry digest drifted from the locked 79-row identity"]),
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
  const helpCases = cases.filter(
    (entry) => entry.helpAvailability !== "omitted",
  );
  return [
    ...inspectHelpCounts(helpCases, families),
    ...inspectTurnInvariants(cases),
    ...inspectReleaseInvariants(cases, digest),
  ];
};

/**
 * @param {ReadonlyArray<HelpUsageRow>} helpRows
 * @param {ReadonlyArray<InventoryRow>} inventory
 */
export const buildRegistryCases = (helpRows, inventory) => {
  const helpByUsage = new Map(helpRows.map((row) => [row.usage, row]));
  return [
    ...inventory.map((row) => buildInventoryCase(row, helpByUsage)),
    ...helpRows
      .filter((row) => isHelpOnlyUsage(row.usage))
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
export const inspectSnapshotDrift = (root) => {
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

/** @param {string} root @returns {RegistrySources} */
const loadRegistrySources = (root) => ({
  contract: readRequiredSource(root, SOURCE_PATHS.contract),
  help: readRequiredSource(root, SOURCE_PATHS.help),
  inventory: readRequiredSource(root, SOURCE_PATHS.inventory),
  methods: readRequiredSource(root, SOURCE_PATHS.methods),
  sdk: readRequiredSource(root, SOURCE_PATHS.sdk),
  sdkProjectWorkspace: readRequiredSource(
    root,
    SOURCE_PATHS.sdkProjectWorkspace,
  ),
  sdkProviderPool: readRequiredSource(root, SOURCE_PATHS.sdkProviderPool),
  sdkRelocation: readRequiredSource(root, SOURCE_PATHS.sdkRelocation),
  sdkSessionMailbox: readRequiredSource(root, SOURCE_PATHS.sdkSessionMailbox),
  sdkVoicePiRelay: readRequiredSource(root, SOURCE_PATHS.sdkVoicePiRelay),
});

/** @param {RegistrySources} sources */
const requiredSourceFindings = (sources) =>
  [
    sources.contract,
    sources.help,
    sources.inventory,
    sources.methods,
    sources.sdk,
    sources.sdkProjectWorkspace,
    sources.sdkProviderPool,
    sources.sdkRelocation,
    sources.sdkSessionMailbox,
    sources.sdkVoicePiRelay,
  ].flatMap((entry) => (entry.finding === false ? [] : [entry.finding]));

/** @param {RegistrySources} sources */
const sourcesAreComplete = (sources) =>
  sources.contract.content !== false &&
  sources.help.content !== false &&
  sources.inventory.content !== false &&
  sources.methods.content !== false &&
  sources.sdk.content !== false &&
  sources.sdkProjectWorkspace.content !== false &&
  sources.sdkProviderPool.content !== false &&
  sources.sdkRelocation.content !== false &&
  sources.sdkSessionMailbox.content !== false &&
  sources.sdkVoicePiRelay.content !== false;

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
    turnInterruptPublic: input.cases.some(
      (entry) =>
        entry.method === "turn.interrupt" &&
        entry.helpAvailability !== "omitted",
    ),
    turnOmittedFromHelp: !input.helpRows.some(
      (row) => row.family === "turn" || /\bturn\b/u.test(row.usage),
    ),
    winClaim: /** @type {const} */ (false),
  };
  return { findings: uniqueFindings, report };
};

/** @param {RegistrySources} required @returns {ParsedSources} */
const parseLoadedSources = (required) => ({
  contractMethods: parseContractMethods(requiredText(required.contract)),
  families: parseHelpFamilyNames(requiredText(required.help)),
  helpRows: parseHelpUsageRows(requiredText(required.help)),
  inventory: parseCliInventory(requiredText(required.inventory)),
  protocolMethods: parseProtocolMethods(requiredText(required.methods)),
  sdkOperations: [
    ...parseSdkOperations(requiredText(required.sdk)),
    ...parseSdkClientOperations(
      requiredText(required.sdkProjectWorkspace),
      "ProjectWorkspaceClient",
    ),
    ...parseSdkClientOperations(
      requiredText(required.sdkProviderPool),
      "ProviderPoolClient",
    ),
    ...parseSdkClientOperations(
      requiredText(required.sdkRelocation),
      "ExecutionRelocationClient",
    ),
    ...parseSdkClientOperations(
      requiredText(required.sdkSessionMailbox),
      "SessionMailboxClient",
    ),
    ...parseSdkClientOperations(
      requiredText(required.sdkVoicePiRelay),
      "VoicePiRelayClient",
    ),
  ],
});

/** @param {ParsedSources} parsed @param {SnapshotDrift} snapshot */
const catalogFromParsed = (parsed, snapshot) => ({
  compactFiles: snapshot.compactFiles,
  compactSources: {},
  contractMethods: parsed.contractMethods,
  helpRows: parsed.helpRows,
  inventory: parsed.inventory,
  protocolMethods: parsed.protocolMethods,
  sdkOperations: parsed.sdkOperations,
});

/** @param {ParsedSources} parsed @param {SnapshotDrift} snapshot @param {string} root */
const loadedFindings = (parsed, snapshot, root) => {
  const cases = buildRegistryCases(parsed.helpRows, parsed.inventory);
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
      ...parseFailureFindings({
        families: parsed.families,
        help: parsed.helpRows,
        inventory: parsed.inventory,
        protocol: parsed.protocolMethods,
        sdk: parsed.sdkOperations,
      }),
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
