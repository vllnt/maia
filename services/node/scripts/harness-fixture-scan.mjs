import console from "node:console";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";

import { isDirectRun } from "../../../scripts/dev/environment.mjs";
import { findSecrets } from "../../../scripts/hooks/staged-files/staged-guard.mjs";

/**
 * Fails when a harness replay fixture holds a value a recording must not keep
 * (H3): a path, home directory, hostname, operating system or kernel string,
 * token, email, scenario prompt, raw run id or a vendor CLI's catalog. A finding names the file, the line and the kind, never
 * the value. The same patterns and catalog keys drive the recorder, so what
 * the scan rejects is what a recording removes. Exit 0: every fixture is clean. Exit 1: a finding, or no
 * fixture at all, because a scan of nothing proves nothing.
 *
 * Usage: node services/node/scripts/harness-fixture-scan.mjs [directory]
 */

/** Every scenario prompt starts with this marker and ends at the next quote or escape, so an unredacted one is findable and redacts whole. */
export const PROMPT_MARKER = "maia-replay-prompt:";

/** The neutral hostname a recording runs under, and the one name a fixture keeps. */
export const NEUTRAL_HOSTNAME = "node-a";

/**
 * @typedef {Readonly<{ kind: string; pattern: RegExp; placeholder: string }>} FixturePattern
 * @typedef {Readonly<{ file: string; kind: string; line: number }>} FixtureFinding
 */

const filesystemRoots =
  "home|Users|root|tmp|var|private|opt|usr|etc|mnt|srv|nix|Volumes|proc|run|dev|workspace|work|app";
const privateAddress = String.raw`10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])(?:\.\d{1,3}){2}`;

/**
 * Applied in this order: a prompt first, so nothing inside it survives; a home
 * directory before the paths under it. A `/home/` or `/Users/` that follows a
 * name, such as a Session's own `<private>/…/session_a/home`, is a folder
 * inside another path, never a host's home: the path pattern takes a whole
 * path that starts at a filesystem root, and a placeholder's path is Maia's.
 * @type {ReadonlyArray<FixturePattern>}
 */
export const FIXTURE_PATTERNS = [
  {
    kind: "prompt",
    pattern: new RegExp(String.raw`${PROMPT_MARKER}[^"\\]*`, "gu"),
    placeholder: "<prompt>",
  },
  {
    kind: "home",
    pattern: new RegExp(
      String.raw`(?:(?<![\w.-])/(?:home|Users)/[^/\s"\\]+|/root\b|~/|[A-Za-z]:\\{1,2}Users\\{1,2}[^\\\s"]+)`,
      "gu",
    ),
    placeholder: "<home>",
  },
  {
    kind: "path",
    pattern: new RegExp(
      String.raw`(?<![\w:/.<>~$-])/(?:${filesystemRoots})(?:/[\w.@+-]+)+`,
      "gu",
    ),
    placeholder: "<path>",
  },
  {
    kind: "hostname",
    pattern: new RegExp(
      String.raw`\b(?:[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*\.(?:local|lan|internal|localdomain|home\.arpa|ts\.net)|ip-\d{1,3}(?:-\d{1,3}){3}|${privateAddress})\b`,
      "giu",
    ),
    placeholder: NEUTRAL_HOSTNAME,
  },
  {
    /* An operating system and machine type as a client reports them, and a kernel by name or release. */
    kind: "system",
    pattern: new RegExp(
      [
        String.raw`\((?:[A-Za-z][\w.]*\s)+\d+(?:\.\d+)*;\s*(?:x86_64|amd64|arm64|aarch64|i[3-6]86)\)`,
        String.raw`\b(?:Linux|Darwin)\s\d+\.\d+[\w.+-]*`,
        String.raw`\b\d+\.\d+\.\d+-\d+-[a-z][a-z0-9]*\b`,
      ].join("|"),
      "gu",
    ),
    placeholder: "<system>",
  },
  {
    kind: "email",
    pattern: /\b[\w.+-]+@(?!example\.com\b)[\w-]+(?:\.[\w-]+)+\b/gu,
    placeholder: "<email>",
  },
  {
    kind: "token",
    pattern: new RegExp(
      [
        String.raw`\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}`,
        String.raw`\bgh[pousr]_[A-Za-z0-9]{20,}`,
        String.raw`\bxox[abposr]-[A-Za-z0-9-]{10,}`,
        String.raw`\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}`,
        String.raw`\bBearer\s+[A-Za-z0-9._~+/=-]{12,}`,
        String.raw`(?:api[_-]?key|token|secret|password)"?\s*[:=]\s*"?[A-Za-z0-9._~+/=-]{12,}`,
      ].join("|"),
      "giu",
    ),
    placeholder: "<token>",
  },
];

/**
 * The keys under which a vendor CLI lists its own catalog in the two frames
 * that carry it: its commands, agents, Skills, plugins, tools, models, styles
 * and feature flags. No adapter reads them, so a recording empties each one
 * and a fixture that holds one filled fails the scan.
 */
export const VENDOR_CATALOG_KEYS = [
  "agents",
  "available_output_styles",
  "capabilities",
  "commands",
  "models",
  "output_style",
  "plugins",
  "skills",
  "slash_commands",
  "terminal_slash_commands",
  "tools",
];

/** The three lists that mark the answer to an adapter's first request. */
const HANDSHAKE_LISTS = ["agents", "commands", "models"];

/**
 * Whether a frame's record carries the vendor's catalog: the frame that opens
 * a turn, or the answer to the adapter's first request.
 * @param {Readonly<Record<string, unknown>>} record
 */
export const holdsVendorCatalog = (record) =>
  (record.type === "system" && record.subtype === "init") ||
  HANDSHAKE_LISTS.every((name) => Array.isArray(record[name]));

/** How a line the vendor process put on the wire ends; no other line carries the catalog. */
const PROCESS_LINE_END = '"wire":"out"}';

/** @param {unknown} value @returns {value is Readonly<Record<string, unknown>>} */
const isRecord = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** @param {unknown} value */
const isFilled = (value) =>
  (Array.isArray(value) || typeof value === "string") && value.length > 0;

/**
 * Whether a value holds a filled catalog key, in itself or in what it holds.
 * @param {unknown} value
 * @returns {boolean}
 */
const holdsCatalogText = (value) => {
  if (Array.isArray(value)) return value.some(holdsCatalogText);
  if (!isRecord(value)) return false;
  return (
    (holdsVendorCatalog(value) &&
      VENDOR_CATALOG_KEYS.some((key) => isFilled(value[key]))) ||
    Object.values(value).some(holdsCatalogText)
  );
};

/** Whether a fixture line is a process line whose frame keeps catalog text. @param {string} text */
const keepsCatalog = (text) => {
  if (!text.endsWith(PROCESS_LINE_END)) return false;
  try {
    return holdsCatalogText(/** @type {unknown} */ (JSON.parse(text)));
  } catch {
    return false;
  }
};

/**
 * An id a run minted. A recording names each one by the order it appears
 * (`<uuid-1>`), so a raw one is a line that no recording wrote.
 */
const RAW_UUID =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/u;

/**
 * A recording host's own name as a whole word, so a short user name does not
 * match inside another word.
 * @param {string} name
 */
export const namePattern = (name) =>
  new RegExp(
    String.raw`(?<![\w-])${name.replaceAll(/[$()*+.?[\\\]^{|}]/gu, String.raw`\$&`)}(?![\w-])`,
    "gu",
  );

/**
 * The kinds of unredacted value a line holds. `names` are values that a
 * recording host alone knows, such as its own hostname and user name.
 * @param {string} text
 * @param {ReadonlyArray<string>} [names]
 * @returns {ReadonlyArray<string>}
 */
export const findingKinds = (text, names = []) => {
  const kinds = FIXTURE_PATTERNS.filter(
    ({ pattern }) => text.search(pattern) !== -1,
  ).map(({ kind }) => kind);
  const named = names.some(
    (name) => name !== "" && text.search(namePattern(name)) !== -1,
  );
  const secret = findSecrets([{ line: 1, path: "", text }]).length > 0;
  return [
    ...new Set([
      ...kinds,
      ...(named ? ["name"] : []),
      ...(secret ? ["token"] : []),
      ...(RAW_UUID.test(text) ? ["uuid"] : []),
      ...(keepsCatalog(text) ? ["catalog"] : []),
    ]),
  ];
};

/**
 * @param {string} file
 * @param {string} text
 * @param {ReadonlyArray<string>} [names]
 * @returns {ReadonlyArray<FixtureFinding>}
 */
export const scanFixtureText = (file, text, names) =>
  text.split("\n").flatMap((line, index) =>
    findingKinds(line, names).map((kind) => ({
      file,
      kind,
      line: index + 1,
    })),
  );

/**
 * Every `.jsonl` file under a directory, sorted.
 * @param {string} directory
 * @returns {ReadonlyArray<string>}
 */
export const fixtureFiles = (directory) =>
  readdirSync(directory, { recursive: true })
    .map(String)
    .filter((name) => name.endsWith(".jsonl"))
    .toSorted()
    .map((name) => join(directory, name));

/**
 * The findings of every fixture under a directory; an empty directory is one finding.
 * @param {string} directory
 * @param {ReadonlyArray<string>} [names]
 * @returns {ReadonlyArray<FixtureFinding>}
 */
export const scanFixtures = (directory, names) => {
  const files = fixtureFiles(directory);
  if (files.length === 0)
    return [{ file: directory, kind: "no-fixtures", line: 0 }];
  return files.flatMap((file) =>
    scanFixtureText(file, readFileSync(file, "utf8"), names),
  );
};

/** @param {ReadonlyArray<FixtureFinding>} findings @param {string} root */
export const describeFindings = (findings, root) =>
  findings
    .map(
      ({ file, kind, line }) =>
        `${relative(root, file)}:${String(line)}: unredacted ${kind}`,
    )
    .join("\n");

if (isDirectRun(import.meta.url)) {
  const directory = resolve(
    process.argv[2] ??
      fileURLToPath(new URL("../src/harness/replay/fixtures", import.meta.url)),
  );
  const findings = scanFixtures(directory);
  if (findings.length > 0) {
    console.error(describeFindings(findings, directory));
    process.exitCode = 1;
  } else {
    console.info(
      `Harness fixtures are redacted: ${String(fixtureFiles(directory).length)} files scanned.`,
    );
  }
}
