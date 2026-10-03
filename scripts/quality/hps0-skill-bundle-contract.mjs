import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const HPS0_MAX_BUNDLE_FILES = 32;
const HPS0_MAX_BUNDLE_BYTES = 256 * 1024;
const HPS0_MAX_SKILL_BYTES = 64 * 1024;
const HPS0_MAX_DESTINATIONS = 16;
const HPS0_SCHEMA_VERSION = "maia.skill/v1";
const HPS0_DESTINATION_SCHEMA_VERSION = "maia.skill-destination/v1";

const LOCK_KEYS = [
  "bundleKind",
  "claimsDigest",
  "commandClaims",
  "compatibility",
  "publisher",
  "requestedCapabilities",
  "schemaVersion",
  "scripts",
];
const COMPAT_KEYS = ["cliMin", "generatedFrom", "protocol"];
const CLAIM_KEYS = [
  "implemented",
  "planned",
  "sourceCandidatesReleaseDisabled",
];
const DESTINATION_KEYS = [
  "conflictPolicy",
  "destinationId",
  "enabled",
  "followSymlinks",
  "harnessFamily",
  "removalPolicy",
  "rootKind",
  "rootResolution",
  "scope",
  "writes",
];
const CATALOG_KEYS = ["destinations", "schemaVersion", "writes"];
const SKILL_FRONTMATTER_KEYS = ["description", "name"];
/** CLI commands outside the Node operation registry: the agent, help, sign-in and version. */
const BUILTIN_COMMANDS = new Set([
  "agent",
  "agent extension",
  "help",
  "login",
  "login claude",
  "login codex",
  "version",
]);
const PLANNED_VERBS = [
  "maia skill",
  "maia extension",
  "maia integration",
  "maia room",
  "maia routine",
  "maia runtime probe grok",
  "maia runtime probe pi",
  "maia runtime probe claude",
  "maia runtime probe cursor",
];
const NAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])$/u;

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
export const isPlainObject = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** @param {unknown} value */
const stringArray = (value) =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

/** @param {unknown} claims */
const digestCommandClaims = (claims) =>
  createHash("sha256").update(JSON.stringify(claims)).digest("hex");

/**
 * @param {ReadonlyArray<string>} expected
 * @param {unknown} value
 */
const exactKeys = (expected, value) => {
  if (!isPlainObject(value)) return false;
  const keys = Object.keys(/** @type {object} */ (value)).sort();
  return (
    keys.length === expected.length &&
    expected.every((key, index) => keys[index] === key)
  );
};

/** @param {string} text */
const frontmatterBody = (text) => {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(text);
  return match?.[1];
};

/**
 * @param {Record<string, string>} fields
 * @param {string} line
 */
const takeFrontmatterLine = (fields, line) => {
  if (line.trim() === "") return;
  if (line.startsWith("  ")) {
    return fields.description === undefined
      ? "SKILL.md frontmatter continuation is invalid"
      : undefined;
  }
  const separator = line.indexOf(":");
  if (separator <= 0) return "SKILL.md frontmatter line is invalid";
  const key = line.slice(0, separator).trim();
  const raw = line.slice(separator + 1).trim();
  if (fields[key] !== undefined) return `SKILL.md duplicates ${key}`;
  fields[key] = raw === ">" ? "" : raw.replace(/^(["'])(.*)\1$/u, "$2");
  return;
};

/** @param {string} body */
const parseFrontmatterFields = (body) => {
  /** @type {Record<string, string>} */
  const fields = {};
  /** @type {string[]} */
  const findings = body
    .split(/\r?\n/u)
    .map((line) => takeFrontmatterLine(fields, line))
    .filter((finding) => finding !== undefined);
  const folded = body
    .split(/\r?\n/u)
    .filter((line) => line.startsWith("  "))
    .map((line) => line.slice(2).trim())
    .filter(Boolean);
  if (folded.length > 0) {
    fields.description = [fields.description ?? "", ...folded]
      .filter(Boolean)
      .join(" ");
  }
  return { fields, findings };
};

/** @param {string} text */
export const parseSkillFrontmatter = (text) => {
  const body = frontmatterBody(text);
  if (body === undefined) {
    return { findings: ["SKILL.md must start with YAML frontmatter"] };
  }
  const parsed = parseFrontmatterFields(body);
  if (!exactKeys(SKILL_FRONTMATTER_KEYS, parsed.fields)) {
    parsed.findings.push(
      "SKILL.md frontmatter may contain only name and description",
    );
  }
  if (!NAME_PATTERN.test(parsed.fields.name ?? "")) {
    parsed.findings.push("SKILL.md name is invalid");
  }
  if ((parsed.fields.description ?? "").length < 8) {
    parsed.findings.push("SKILL.md description is missing");
  }
  return parsed.findings.length > 0
    ? { findings: parsed.findings }
    : { fields: parsed.fields, findings: parsed.findings };
};

/** @param {ReadonlyArray<string>} words */
const commandFromWords = (words) => {
  const second = words[1];
  if (
    words[0] === "run" &&
    (second === "task" ||
      second === "inbox" ||
      second === "question" ||
      second === "dispatch")
  ) {
    return words.slice(0, 3).join(" ");
  }
  if (words[0] === "workspace" && second === "repo") {
    return words.slice(0, 3).join(" ");
  }
  if (words[0] === "runtime" && second === "probe") {
    return words.slice(0, 3).join(" ");
  }
  if (words[0] === "terminal" && second === "controller") {
    return words.slice(0, 3).join(" ");
  }
  if (words[0] === "status" || words[0] === "help" || words[0] === "version") {
    return words[0];
  }
  return words.slice(0, 2).join(" ");
};

/** @param {string} markdown */
export const extractSkillCommands = (markdown) =>
  [...markdown.matchAll(/`maia(?:\s+--json)?\s+([^`]+)`/gu)].map((match) =>
    commandFromWords(
      (match[1] ?? "")
        .split(/\s+/u)
        .filter((token) => /^[a-z][a-z0-9-]*$/u.test(token)),
    ),
  );

/** @param {string} markdown */
export const findPlannedExecutables = (markdown) =>
  PLANNED_VERBS.filter((verb) => markdown.toLowerCase().includes(verb));

/** @param {Record<string, unknown>} lock */
const inspectLockIdentity = (lock) => {
  /** @type {string[]} */
  const findings = [];
  if (lock.schemaVersion !== HPS0_SCHEMA_VERSION) {
    findings.push("registry-lock schemaVersion is invalid");
  }
  if (
    lock.bundleKind !== "maia-cli" &&
    lock.bundleKind !== "maia-orchestration" &&
    lock.bundleKind !== "maia-worker"
  ) {
    findings.push("registry-lock bundleKind is invalid");
  }
  if (lock.publisher !== "maia") {
    findings.push("registry-lock publisher is invalid");
  }
  if (!Array.isArray(lock.scripts) || lock.scripts.length > 0) {
    findings.push("registry-lock scripts must be empty");
  }
  if (
    !Array.isArray(lock.requestedCapabilities) ||
    lock.requestedCapabilities.length > 0
  ) {
    findings.push("registry-lock requestedCapabilities must be empty");
  }
  if (!exactKeys(COMPAT_KEYS, lock.compatibility)) {
    findings.push("registry-lock compatibility keys are invalid");
  }
  return findings;
};

/** @param {Record<string, unknown>} lock */
const inspectLockClaims = (lock) => {
  /** @type {string[]} */
  const findings = [];
  if (
    !exactKeys(CLAIM_KEYS, lock.commandClaims) ||
    !isPlainObject(lock.commandClaims)
  ) {
    return ["registry-lock commandClaims keys are invalid"];
  }
  const claims = /** @type {Record<string, unknown>} */ (lock.commandClaims);
  if (
    !stringArray(claims.implemented) ||
    !stringArray(claims.sourceCandidatesReleaseDisabled) ||
    !stringArray(claims.planned)
  ) {
    findings.push("registry-lock commandClaims values are invalid");
  }
  if (Array.isArray(claims.planned) && claims.planned.length > 0) {
    findings.push("core registry-lock planned claims must be empty");
  }
  if (
    typeof lock.claimsDigest === "string" &&
    lock.claimsDigest !== digestCommandClaims(lock.commandClaims)
  ) {
    findings.push("registry-lock claimsDigest does not match commandClaims");
  }
  return findings;
};

/** @param {unknown} value */
export const inspectRegistryLock = (value) => {
  if (!exactKeys(LOCK_KEYS, value) || !isPlainObject(value)) {
    return { findings: ["registry-lock.json has extra or missing keys"] };
  }
  const lock = /** @type {Record<string, unknown>} */ (value);
  return {
    findings: [...inspectLockIdentity(lock), ...inspectLockClaims(lock)],
    lock,
  };
};

/** @param {unknown} value */
export const inspectDestinationCatalog = (value) => {
  if (!exactKeys(CATALOG_KEYS, value) || !isPlainObject(value)) {
    return { findings: ["destination catalog has extra or missing keys"] };
  }
  const catalog = /** @type {Record<string, unknown>} */ (value);
  /** @type {string[]} */
  const findings = [];
  if (catalog.schemaVersion !== HPS0_DESTINATION_SCHEMA_VERSION) {
    findings.push("destination catalog schemaVersion is invalid");
  }
  if (catalog.writes !== "none_in_hps0") {
    findings.push("destination catalog writes must be none_in_hps0");
  }
  if (!Array.isArray(catalog.destinations)) {
    return { findings: ["destination catalog destinations must be an array"] };
  }
  if (
    catalog.destinations.length === 0 ||
    catalog.destinations.length > HPS0_MAX_DESTINATIONS
  ) {
    findings.push("destination catalog exceeds the destination bound");
  }
  catalog.destinations.forEach((entry, index) => {
    inspectDestination(entry, index).forEach((finding) =>
      findings.push(finding),
    );
  });
  return { findings };
};

/**
 * @param {unknown} value
 * @param {number} index
 */
const inspectDestination = (value, index) => {
  if (!exactKeys(DESTINATION_KEYS, value) || !isPlainObject(value)) {
    return [`destination ${String(index)} has extra or missing keys`];
  }
  const destination = /** @type {Record<string, unknown>} */ (value);
  /** @type {string[]} */
  const findings = [];
  if (destination.followSymlinks !== false) {
    findings.push(`destination ${String(index)} must not follow symlinks`);
  }
  if (destination.writes !== "none_in_hps0") {
    findings.push(`destination ${String(index)} writes must be none_in_hps0`);
  }
  if (destination.rootResolution !== "adapter_owned") {
    findings.push(`destination ${String(index)} rootResolution is invalid`);
  }
  if (destination.scope === "device" && destination.enabled !== false) {
    findings.push(`destination ${String(index)} device scope is enabled`);
  }
  if (/"(?:\/|~\/|[A-Za-z]:\\)/u.test(JSON.stringify(destination))) {
    findings.push(`destination ${String(index)} hard-codes a host path`);
  }
  return findings;
};

/**
 * @typedef {{
 *   bytes: number;
 *   kind: "directory" | "file" | "symlink";
 *   relativePath: string;
 * }} BundleEntry
 */

/**
 * @param {string} directory
 * @returns {ReadonlyArray<BundleEntry>}
 */
const listBundleEntries = (directory) => {
  const root = resolve(directory);
  /** @type {BundleEntry[]} */
  const entries = [];
  /** @param {string} relativePath */
  const visit = (relativePath) => {
    const full = relativePath === "" ? root : join(root, relativePath);
    const stats = lstatSync(full);
    if (stats.isSymbolicLink()) {
      entries.push({
        bytes: 0,
        kind: "symlink",
        relativePath: relativePath || ".",
      });
      return;
    }
    if (stats.isDirectory()) {
      if (relativePath !== "") {
        entries.push({ bytes: 0, kind: "directory", relativePath });
      }
      readdirSync(full).forEach((name) => {
        visit(relativePath === "" ? name : `${relativePath}/${name}`);
      });
      return;
    }
    entries.push({ bytes: stats.size, kind: "file", relativePath });
  };
  visit("");
  return entries;
};

/**
 * @param {string} directory
 * @param {string} relativePath
 */
const bundlePathEscapes = (directory, relativePath) => {
  const root = resolve(directory);
  const target = resolve(root, relativePath);
  const resolved = relative(root, target);
  return resolved.startsWith("..") || resolved === "";
};

/**
 * Node-backed command routes from the CLI command tree's feature fragments:
 * leaf rows `["<usage>", 0 | 1, <operations>, ...]` that name an operation.
 * @param {string} source
 * @returns {{ candidates: Set<string>; implemented: Set<string> }}
 */
export const parseRegistryInventory = (source) => {
  const implemented = new Set();
  const candidates = new Set();
  const pattern = /\[\s*"([a-z][^"]*)",\s*([01]),\s*(?:"[a-z]|\[)/gu;
  [...source.matchAll(pattern)].forEach((match) => {
    const captured = match[1] ?? "";
    const route = commandFromWords(
      captured
        .split(/\s+/u)
        .filter((token) => /^[a-z][a-z0-9-]*$/u.test(token)),
    );
    if (match[2] === "0") implemented.add(route);
    else candidates.add(route);
  });
  return { candidates, implemented };
};

/**
 * @param {string} claim
 * @param {Set<string>} routes
 */
const claimIsCovered = (claim, routes) =>
  [...routes].some((route) => route === claim || route.startsWith(`${claim} `));

/** @param {ReadonlyArray<BundleEntry>} entries */
const inspectForbiddenEntries = (entries) => {
  /** @type {string[]} */
  const findings = [];
  const names = new Set(
    entries
      .filter((entry) => entry.kind === "file")
      .map((entry) => entry.relativePath),
  );
  if (names.has("README.md") || names.has("agents/openai.yaml")) {
    findings.push("bundle contains a forbidden Skill product file");
  }
  if (
    entries.some(
      (entry) =>
        entry.relativePath === "scripts" ||
        entry.relativePath.startsWith("scripts/"),
    )
  ) {
    findings.push("bundle contains scripts");
  }
  return findings;
};

/** @param {string} directory */
const inspectBundleTree = (directory) => {
  /** @type {string[]} */
  const findings = [];
  const entries = listBundleEntries(directory);
  if (entries.some((entry) => entry.kind === "symlink")) {
    findings.push("bundle contains a symlink leaf");
  }
  entries
    .filter(
      (entry) =>
        entry.relativePath.includes("..") ||
        bundlePathEscapes(directory, entry.relativePath),
    )
    .forEach(() => findings.push("bundle path escapes the bundle root"));
  const files = entries.filter((entry) => entry.kind === "file");
  const totalBytes = files.reduce((sum, entry) => sum + entry.bytes, 0);
  if (files.length > HPS0_MAX_BUNDLE_FILES) {
    findings.push("bundle exceeds the 32-file bound");
  }
  if (totalBytes > HPS0_MAX_BUNDLE_BYTES) {
    findings.push("bundle exceeds the 256 KiB bound");
  }
  inspectForbiddenEntries(entries).forEach((finding) => findings.push(finding));
  return findings;
};

/**
 * @param {string} directory
 * @param {{ candidates: Set<string>; implemented: Set<string> }} inventory
 */
/**
 * @param {string} markdown
 * @param {Record<string, unknown>} lock
 * @param {{ candidates: Set<string>; implemented: Set<string> }} inventory
 */
const inspectBundleDocuments = (markdown, lock, inventory) => {
  const frontmatter = parseSkillFrontmatter(markdown);
  /** @type {string[]} */
  const findings = [...frontmatter.findings];
  if (frontmatter.fields && frontmatter.fields.name !== lock.bundleKind) {
    findings.push("SKILL.md name must equal registry-lock bundleKind");
  }
  if (isPlainObject(lock.commandClaims)) {
    inspectClaimHonesty(
      markdown,
      /** @type {Record<string, unknown>} */ (lock.commandClaims),
      inventory,
    ).forEach((finding) => findings.push(finding));
  }
  findPlannedExecutables(markdown).forEach((verb) => {
    findings.push(`SKILL.md teaches planned verb ${verb}`);
  });
  return findings;
};

/**
 * @param {string} directory
 * @param {{ candidates: Set<string>; implemented: Set<string> }} inventory
 */
export const inspectSkillBundle = (directory, inventory) => {
  const findings = inspectBundleTree(directory);
  const skillPath = join(directory, "SKILL.md");
  const lockPath = join(directory, "registry-lock.json");
  if (!existsSync(skillPath) || !existsSync(lockPath)) {
    return {
      findings: [
        ...findings,
        "bundle is missing SKILL.md or registry-lock.json",
      ],
    };
  }
  if (lstatSync(skillPath).size > HPS0_MAX_SKILL_BYTES) {
    findings.push("SKILL.md exceeds the 64 KiB bound");
  }
  const lockResult = inspectRegistryLock(
    JSON.parse(readFileSync(lockPath, "utf8")),
  );
  lockResult.findings.forEach((finding) => findings.push(finding));
  if (lockResult.lock) {
    inspectBundleDocuments(
      readFileSync(skillPath, "utf8"),
      lockResult.lock,
      inventory,
    ).forEach((finding) => findings.push(finding));
  }
  return { findings };
};

/**
 * @param {string} markdown
 * @param {Record<string, unknown>} claims
 * @param {{ candidates: Set<string>; implemented: Set<string> }} inventory
 */
const inspectClaimHonesty = (markdown, claims, inventory) => {
  /** @type {string[]} */
  const findings = [];
  const implemented = /** @type {string[]} */ (claims.implemented ?? []);
  const candidates = /** @type {string[]} */ (
    claims.sourceCandidatesReleaseDisabled ?? []
  );
  implemented
    .filter((claim) => !claimIsCovered(claim, inventory.implemented))
    .forEach((claim) => {
      findings.push(
        `implemented claim is not in the foundation registry: ${claim}`,
      );
    });
  candidates
    .filter((claim) => !claimIsCovered(claim, inventory.candidates))
    .forEach((claim) => {
      findings.push(
        `candidate claim is not in the candidate registry: ${claim}`,
      );
    });
  const allowed = new Set([...implemented, ...candidates, ...BUILTIN_COMMANDS]);
  extractSkillCommands(markdown)
    .filter((command) => command !== "" && !claimIsCovered(command, allowed))
    .forEach((command) => {
      findings.push(`SKILL.md command is not claimed: ${command}`);
    });
  return findings;
};

/** @param {string} root */
export const hps0FixtureRoot = (root) =>
  join(root, "scripts", "fixtures", "maia-core-skills");
