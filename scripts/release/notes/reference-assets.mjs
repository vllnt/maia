import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual, parseArgs } from "node:util";

import { isDirectRun, repositoryRoot } from "../../dev/environment.mjs";
import { runChecked, runRepositoryGit } from "../../lib/process.mjs";

/**
 * Machine-readable references of one release, attached to its GitHub release
 * so a consumer that polls releases can find them. Each reference asset
 * carries the release version and commit and the SHA-256 of its content. The
 * index lists every file of the release (the three references, the docs
 * bundle and the changelog, which `documentation-bundle.mjs` adds at the tag) with its
 * own SHA-256 and size, so a poller reads one file.
 * @typedef {Readonly<{ cliHelp: unknown; configSchema: unknown; sdkApi: unknown }>} ReferenceSources
 * @typedef {Readonly<{ method: string; policy: unknown; primitives: unknown; projections: Readonly<{ cli: boolean; coordinator: unknown; desktop: unknown; mobile: unknown; voice: unknown }>; sdk: unknown }>} Operation
 */

export const REFERENCE_SCHEMA = "maia.reference/v1";
export const REFERENCE_INDEX_NAME = "maia-reference-index.json";
export const DOCS_BUNDLE_NAME = "docs-bundle.tar";
export const CHANGELOG_NAME = "CHANGELOG.md";

/** One short-lived `maia help --json` child, bounded in time and output. */
const HELP_TIMEOUT_MILLISECONDS = 60_000;
const HELP_OUTPUT_LIMIT_BYTES = 8 * 1024 * 1024;
const AGENT_ENTRY = "packages/agent/dist/index.js";

/** @type {ReadonlyArray<Readonly<{ kind: string; name: string; source: keyof ReferenceSources }>>} */
const REFERENCE_KINDS = Object.freeze([
  { kind: "cli-help", name: "cli-help.json", source: "cliHelp" },
  { kind: "config-schema", name: "config-schema.json", source: "configSchema" },
  { kind: "sdk-api", name: "sdk-api.json", source: "sdkApi" },
]);

/** Every file of a release that the index lists; the index is the one it does not. */
const RELEASE_ASSETS = Object.freeze([
  ...REFERENCE_KINDS,
  { kind: "docs-bundle", name: DOCS_BUNDLE_NAME },
  { kind: "changelog", name: CHANGELOG_NAME },
]);

/** @param {string} left @param {string} right */
const byText = (left, right) => Number(left > right) - Number(left < right);

/** A copy with every object's keys sorted, so equal content always has equal bytes. @param {unknown} value @returns {unknown} */
const sortedKeys = (value) => {
  if (Array.isArray(value)) return value.map(sortedKeys);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([left], [right]) => byText(left, right))
      .map(([key, nested]) => [key, sortedKeys(nested)]),
  );
};

/** @param {unknown} value */
const jsonText = (value) =>
  `${JSON.stringify(sortedKeys(value), undefined, 2)}\n`;

/** @param {string | Uint8Array} data */
const sha256 = (data) => createHash("sha256").update(data).digest("hex");

/** @param {Readonly<{ sha: string; version: string }>} release */
const requireRelease = ({ sha, version }) => {
  if (version.length === 0) throw new Error("A release version is required.");
  if (!/^[0-9a-f]{40}$/u.test(sha))
    throw new Error("A 40-character lowercase commit SHA is required.");
};

/**
 * @param {Readonly<{ kind: string; sha: string; version: string }>} release
 * @param {unknown} content
 */
const assetText = ({ kind, sha, version }, content) =>
  jsonText({
    content,
    contentSha256: sha256(jsonText(content)),
    kind,
    schema: REFERENCE_SCHEMA,
    sha,
    version,
  });

/**
 * The three reference files of one release, by file name.
 * @param {Readonly<{ sha: string; sources: ReferenceSources; version: string }>} options
 * @returns {ReadonlyMap<string, string>}
 */
export const buildReferenceAssets = ({ sha, sources, version }) => {
  requireRelease({ sha, version });
  return new Map(
    REFERENCE_KINDS.map(({ kind, name, source }) => {
      if (sources[source] === undefined)
        throw new Error(`The ${kind} reference has no content.`);
      return /** @type {const} */ ([
        name,
        assetText({ kind, sha, version }, sources[source]),
      ]);
    }),
  );
};

/** @param {string} directory @param {string} name */
const readAsset = (directory, name) => {
  const path = join(directory, name);
  if (!existsSync(path))
    throw new Error(`The release asset ${name} is missing from ${directory}.`);
  return readFileSync(path);
};

/**
 * Every release file of `directory` with its kind, size and SHA-256. A missing
 * file fails, naming it.
 * @param {Readonly<{ directory: string; sha: string; version: string }>} release
 */
const indexOf = ({ directory, sha, version }) => {
  requireRelease({ sha, version });
  return {
    assets: RELEASE_ASSETS.map(({ kind, name }) => {
      const bytes = readAsset(directory, name);
      return { bytes: bytes.length, kind, name, sha256: sha256(bytes) };
    }),
    schema: REFERENCE_SCHEMA,
    sha,
    tag: `v${version}`,
    version,
  };
};

/** @param {Readonly<{ directory: string; sha: string; version: string }>} release */
export const buildReferenceIndex = (release) => jsonText(indexOf(release));

/** @param {string} directory @returns {unknown} */
const readIndex = (directory) => {
  const text = readAsset(directory, REFERENCE_INDEX_NAME).toString("utf8");
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${REFERENCE_INDEX_NAME} is not JSON.`);
  }
};

/**
 * The first expected asset that the stored index does not list unchanged.
 * @param {unknown} stored @param {Readonly<{ assets: ReadonlyArray<Readonly<{ name: string }>> }>} expected
 */
const unmatchedAsset = (stored, expected) => {
  const listed = /** @type {{ assets?: unknown } | undefined} */ (stored)
    ?.assets;
  return expected.assets.find(
    (asset) =>
      !Array.isArray(listed) ||
      !listed.some((entry) => isDeepStrictEqual(entry, asset)),
  );
};

/**
 * Fails, naming the file, unless `directory` holds every file of the release
 * and nothing else, and its index lists each one with its current size and
 * SHA-256.
 * @param {Readonly<{ directory: string; sha: string; version: string }>} release
 */
export const checkReferenceAssets = (release) => {
  const expected = indexOf(release);
  const stored = readIndex(release.directory);
  if (!isDeepStrictEqual(stored, expected)) {
    const wrong = unmatchedAsset(stored, expected);
    throw new Error(
      wrong === undefined
        ? `${REFERENCE_INDEX_NAME} is not the index of v${release.version}.`
        : `${wrong.name} differs from its entry in ${REFERENCE_INDEX_NAME}, or the entry is missing.`,
    );
  }
  const unlisted = readdirSync(release.directory).filter(
    (name) =>
      name !== REFERENCE_INDEX_NAME &&
      !RELEASE_ASSETS.some((asset) => asset.name === name),
  );
  if (unlisted.length > 0)
    throw new Error(
      `${REFERENCE_INDEX_NAME} does not list ${unlisted.join(", ")}.`,
    );
};

/**
 * @template T
 * @param {string} method @param {string} field @param {T | undefined} value @returns {T}
 */
const present = (method, field, value) => {
  if (value === undefined)
    throw new Error(`The ${method} operation has no ${field}.`);
  return value;
};

/**
 * Each operation with its policy, SDK binding, the surfaces that offer it and the
 * JSON Schema of its parameters. JSON.stringify drops an undefined field
 * without a trace, so a renamed or missing field fails here instead of
 * vanishing from the published reference.
 * @param {ReadonlyArray<Operation>} operations
 * @param {Readonly<Record<string, unknown>>} parameters
 */
export const sdkApiOf = (operations, parameters) => ({
  operations: operations
    .map(({ method, policy, primitives, projections, sdk }) => {
      /** @param {string} field @param {unknown} value */
      const need = (field, value) => present(method, field, value);
      return {
        exposure: {
          cli: need("projections.cli", projections.cli),
          coordinator:
            need("projections.coordinator", projections.coordinator) !== false,
          desktop: need("projections.desktop", projections.desktop) !== false,
          mobile: need("projections.mobile", projections.mobile) !== false,
          voice: need("projections.voice", projections.voice) !== false,
        },
        method,
        parameters: need("parameters", parameters[method]),
        policy: need("policy", policy),
        primitives: need("primitives", primitives),
        sdk: need("sdk", sdk),
      };
    })
    .sort((left, right) => byText(left.method, right.method)),
});

/**
 * @param {string} root @param {string} path @param {string} name
 * @returns {Promise<unknown>}
 */
const exportOf = async (root, path, name) => {
  /** @type {unknown} */
  const module = await import(pathToFileURL(join(root, path)).href);
  /** @type {unknown} */
  const value =
    typeof module === "object" && module !== null
      ? Reflect.get(module, name)
      : undefined;
  if (value === undefined) throw new Error(`${path} does not export ${name}.`);
  return value;
};

/** @param {unknown} callable @returns {unknown} */
const callExport = (callable) => {
  if (typeof callable !== "function")
    throw new Error("The built protocol does not have the expected exports.");
  return Reflect.apply(callable, undefined, []);
};

/**
 * The three references, read from the built protocol, agent and CLI.
 * @param {Readonly<{ cli: string; root: string }>} options
 * @returns {Promise<ReferenceSources>}
 */
export const readReferenceSources = async ({ cli, root }) => {
  const protocol = "packages/protocol/dist/index.js";
  const configSchema = callExport(
    await exportOf(root, AGENT_ENTRY, "maiaConfigJsonSchema"),
  );
  const parameters = callExport(
    await exportOf(root, protocol, "operationParametersJsonSchemas"),
  );
  const operations = await exportOf(
    root,
    "packages/protocol/dist/feature/index.js",
    "MAIA_FEATURE_OPERATIONS",
  );
  if (
    typeof parameters !== "object" ||
    parameters === null ||
    !Array.isArray(operations)
  )
    throw new Error("The built protocol does not have the expected exports.");
  return {
    cliHelp: JSON.parse(runCli({ arguments: [cli, "help", "--json"], root })),
    configSchema,
    sdkApi: sdkApiOf(
      /** @type {ReadonlyArray<Operation>} sdkApiOf rejects a missing field */ (
        operations
      ),
      Object.fromEntries(Object.entries(parameters)),
    ),
  };
};

/** @param {Readonly<{ arguments: ReadonlyArray<string>; root: string }>} options */
const runCli = ({ arguments: cliArguments, root }) =>
  runChecked({
    arguments: cliArguments,
    command: process.execPath,
    cwd: root,
    maximumBufferBytes: HELP_OUTPUT_LIMIT_BYTES,
    timeoutMilliseconds: HELP_TIMEOUT_MILLISECONDS,
  });

/** The commit a reference names must be the one built. @param {string} root @param {string} sha */
const requireCheckedOutCommit = (root, sha) => {
  const head = runRepositoryGit({
    arguments: ["rev-parse", "HEAD"],
    cwd: root,
  });
  if (head.status !== 0 || head.stdout.trim() !== sha)
    throw new Error(`--sha ${sha} is not the checked-out commit.`);
};

/**
 * Writes the reference files of the release built from `root`, after it
 * checks that the commit and the version name that build.
 * @param {Readonly<{ args: ReadonlyArray<string>; root: string }>} options
 */
export const writeReferences = async ({ args, root }) => {
  const { values } = parseArgs({
    args: [...args],
    options: {
      cli: { type: "string" },
      directory: { type: "string" },
      sha: { type: "string" },
      version: { type: "string" },
    },
  });
  const { cli, directory, sha, version } = values;
  if (!cli || !directory || !sha || !version)
    throw new Error("Expected --cli, --directory, --sha and --version.");
  requireCheckedOutCommit(root, sha);
  const built = runCli({ arguments: [resolve(cli), "--version"], root }).trim();
  if (built !== version)
    throw new Error(
      `--version ${version} is not the built CLI version ${built}.`,
    );
  const files = buildReferenceAssets({
    sha,
    sources: await readReferenceSources({ cli: resolve(cli), root }),
    version,
  });
  mkdirSync(directory, { recursive: true });
  [...files].forEach(([name, text]) => {
    writeFileSync(join(directory, name), text);
  });
};

if (isDirectRun(import.meta.url))
  await writeReferences({ args: process.argv.slice(2), root: repositoryRoot });
