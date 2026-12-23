import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../../lib/process.mjs";

import {
  buildReferenceAssets,
  buildReferenceIndex,
  checkReferenceAssets,
  readReferenceSources,
  REFERENCE_INDEX_NAME,
  REFERENCE_SCHEMA,
  sdkApiOf,
  writeReferences,
} from "./reference-assets.mjs";

/**
 * @typedef {Readonly<{ bytes: number; kind: string; name: string; sha256: string }>} ListedAsset
 * @typedef {Readonly<{ assets: ReadonlyArray<ListedAsset>; schema: string; sha: string; tag: string; version: string }>} Index
 * @typedef {Readonly<{ content: unknown; contentSha256: string; sha: string; version: string }>} Asset
 */

const sha = "0123456789abcdef0123456789abcdef01234567";
const version = "0.1.0-canary.7";
const sources = {
  cliHelp: { commands: [{ name: "status" }], schema: "help" },
  configSchema: { properties: { runtimes: {} }, type: "object" },
  sdkApi: { operations: [{ method: "node.status" }] },
};

/** @param {string} text */
const sha256 = (text) => createHash("sha256").update(text).digest("hex");

/** @param {ReadonlyMap<string, string>} files @param {string} name @returns {string} */
const textOf = (files, name) => files.get(name) ?? "";

const releaseNames = [
  "cli-help.json",
  "config-schema.json",
  "sdk-api.json",
  "docs-bundle.tar",
  "CHANGELOG.md",
];

/**
 * A release directory as the release job has it after `documentation-bundle.mjs
 * write`: the three references, the docs bundle, the changelog and the index.
 * @param {string} directory
 */
const writeRelease = (directory) => {
  const files = new Map([
    ...buildReferenceAssets({ sha, sources, version }),
    ["CHANGELOG.md", "# Changelog\n"],
    ["docs-bundle.tar", "bundle"],
  ]);
  files.forEach((text, name) => {
    writeFileSync(join(directory, name), text);
  });
  writeFileSync(
    join(directory, REFERENCE_INDEX_NAME),
    buildReferenceIndex({ directory, sha, version }),
  );
};

/** @param {(directory: string) => void} body */
const withRelease = (body) => {
  const directory = mkdtempSync(join(tmpdir(), "maia-reference-index-"));
  try {
    writeRelease(directory);
    body(directory);
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
};

/** @param {string} directory @param {string} [release] */
const check = (directory, release = version) => {
  checkReferenceAssets({ directory, sha, version: release });
};

void test("the index lists every release file with its size and SHA-256", () => {
  withRelease((directory) => {
    const index = /** @type {Index} */ (
      JSON.parse(readFileSync(join(directory, REFERENCE_INDEX_NAME), "utf8"))
    );
    assert.equal(index.schema, REFERENCE_SCHEMA);
    assert.deepEqual(
      [index.version, index.sha, index.tag],
      [version, sha, `v${version}`],
    );
    assert.deepEqual(
      index.assets.map(({ kind }) => kind),
      ["cli-help", "config-schema", "sdk-api", "docs-bundle", "changelog"],
    );
    assert.deepEqual(
      index.assets.map(({ name }) => name),
      releaseNames,
    );
    index.assets.forEach((asset) => {
      const bytes = readFileSync(join(directory, asset.name));
      assert.equal(asset.sha256, sha256(bytes.toString("utf8")));
      assert.equal(asset.bytes, bytes.length);
    });
  });
});

void test("the references take the agreed names, and the index lists none of itself", () => {
  const files = buildReferenceAssets({ sha, sources, version });
  assert.deepEqual([...files.keys()], releaseNames.slice(0, 3));
  withRelease((directory) => {
    const index = /** @type {Index} */ (
      JSON.parse(readFileSync(join(directory, REFERENCE_INDEX_NAME), "utf8"))
    );
    assert.ok(index.assets.every(({ name }) => name !== REFERENCE_INDEX_NAME));
  });
});

void test("each asset carries the version, the commit and the digest of its content", () => {
  const files = buildReferenceAssets({ sha, sources, version });
  const asset = /** @type {Asset} */ (
    JSON.parse(textOf(files, "config-schema.json"))
  );
  assert.deepEqual(asset.content, sources.configSchema);
  assert.equal(asset.version, version);
  assert.equal(asset.sha, sha);
  assert.equal(
    asset.contentSha256,
    sha256(`${JSON.stringify(sources.configSchema, undefined, 2)}\n`),
  );
});

void test("equal content gives equal bytes whatever its key order", () => {
  const reordered = {
    cliHelp: { commands: [{ name: "status" }], schema: "help" },
    configSchema: Object.fromEntries(
      Object.entries(sources.configSchema).reverse(),
    ),
    sdkApi: { operations: [{ method: "node.status" }] },
  };
  assert.deepEqual(
    buildReferenceAssets({ sha, sources: reordered, version }),
    buildReferenceAssets({ sha, sources, version }),
  );
});

void test("a different version changes the digests", () => {
  const other = buildReferenceAssets({
    sha,
    sources,
    version: "0.1.0-canary.8",
  });
  const files = buildReferenceAssets({ sha, sources, version });
  [...files.keys()].forEach((name) => {
    assert.notEqual(textOf(other, name), textOf(files, name), name);
  });
  withRelease((directory) => {
    assert.notEqual(
      buildReferenceIndex({ directory, sha, version: "0.1.0-canary.8" }),
      readFileSync(join(directory, REFERENCE_INDEX_NAME), "utf8"),
    );
  });
});

void test("it refuses a missing version, a malformed commit or an empty source", () => {
  assert.throws(
    () => buildReferenceAssets({ sha, sources, version: "" }),
    /version is required/u,
  );
  assert.throws(
    () => buildReferenceAssets({ sha: "abc", sources, version }),
    /40-character/u,
  );
  assert.throws(
    () =>
      buildReferenceAssets({
        sha,
        sources: { ...sources, sdkApi: undefined },
        version,
      }),
    /sdk-api reference has no content/u,
  );
  withRelease((directory) => {
    assert.throws(
      () => buildReferenceIndex({ directory, sha: "abc", version }),
      /40-character/u,
    );
  });
});

void test("the check passes on a complete release the index describes", () => {
  withRelease((directory) => {
    check(directory);
  });
});

void test("a missing asset fails the check, naming it", () => {
  [...releaseNames, REFERENCE_INDEX_NAME].forEach((name) => {
    withRelease((directory) => {
      rmSync(join(directory, name));
      assert.throws(
        () => {
          check(directory);
        },
        new RegExp(`${name.replace(".", "\\.")} is missing`, "u"),
        name,
      );
    });
  });
});

void test("a byte difference fails the check, naming the asset, even at the same size", () => {
  releaseNames.forEach((name) => {
    withRelease((directory) => {
      const path = join(directory, name);
      const text = readFileSync(path, "utf8");
      writeFileSync(
        path,
        `${text.startsWith("a") ? "b" : "a"}${text.slice(1)}`,
      );
      assert.throws(
        () => {
          check(directory);
        },
        new RegExp(`${name.replace(".", "\\.")} differs from its entry`, "u"),
        name,
      );
    });
  });
});

void test("a file the index does not list fails the check", () => {
  withRelease((directory) => {
    writeFileSync(join(directory, "stray.json"), "{}");
    assert.throws(() => {
      check(directory);
    }, /does not list stray\.json/u);
  });
});

void test("an index that drops an entry, adds one or is not JSON fails the check", () => {
  withRelease((directory) => {
    const path = join(directory, REFERENCE_INDEX_NAME);
    const index = /** @type {Index} */ (JSON.parse(readFileSync(path, "utf8")));
    const entry = { bytes: 1, kind: "extra", name: "extra.json", sha256: "0" };
    writeFileSync(
      path,
      JSON.stringify({ ...index, assets: index.assets.slice(0, 4) }),
    );
    assert.throws(() => {
      check(directory);
    }, /CHANGELOG\.md differs from its entry/u);
    writeFileSync(
      path,
      JSON.stringify({ ...index, assets: [...index.assets, entry] }),
    );
    assert.throws(() => {
      check(directory);
    }, /is not the index of v0\.1\.0-canary\.7/u);
    writeFileSync(path, "not json");
    assert.throws(() => {
      check(directory);
    }, /is not JSON/u);
  });
});

void test("an index of another release fails the check", () => {
  withRelease((directory) => {
    assert.throws(() => {
      check(directory, "0.1.0-canary.8");
    }, /is not the index of v0\.1\.0-canary\.8/u);
  });
});

const policy = { risk: "read" };
const sdk = { client: "node.status" };

/** @param {string} method @param {Record<string, unknown>} [projections] */
const operation = (method, projections = {}) => ({
  method,
  policy,
  primitives: ["read"],
  projections: {
    cli: true,
    coordinator: false,
    desktop: "reviewed-renderer-local-node",
    mobile: "sdk-client",
    voice: { bindings: [], tool: "status" },
    ...projections,
  },
  sdk,
});

void test("exposure is five booleans, and a surface set to false is not offered", () => {
  const { operations } = sdkApiOf(
    [
      operation("b.second", { desktop: false, mobile: false, voice: false }),
      operation("a.first"),
    ],
    { ["a.first"]: { type: "object" }, ["b.second"]: { type: "object" } },
  );
  assert.deepEqual(
    operations.map(({ method }) => method),
    ["a.first", "b.second"],
  );
  assert.deepEqual(operations[0]?.exposure, {
    cli: true,
    coordinator: false,
    desktop: true,
    mobile: true,
    voice: true,
  });
  assert.deepEqual(operations[1]?.exposure, {
    cli: true,
    coordinator: false,
    desktop: false,
    mobile: false,
    voice: false,
  });
});

void test("a renamed or missing field fails instead of vanishing from the reference", () => {
  const parameters = { ["a.first"]: { type: "object" } };
  ["cli", "coordinator", "desktop", "mobile", "voice"].forEach((field) => {
    assert.throws(
      () =>
        sdkApiOf([operation("a.first", { [field]: undefined })], parameters),
      new RegExp(`a\\.first operation has no projections\\.${field}`, "u"),
      field,
    );
  });
  assert.throws(
    () =>
      sdkApiOf([{ ...operation("a.first"), policy: undefined }], parameters),
    /no policy/u,
  );
  assert.throws(
    () => sdkApiOf([operation("a.first")], {}),
    /a\.first operation has no parameters/u,
  );
});

/** The built agent of a release, which owns the config schema. @param {string} root */
const writeAgentBuild = (root) => {
  mkdirSync(join(root, "packages/agent/dist"), { recursive: true });
  writeFileSync(
    join(root, "packages/agent/dist/index.js"),
    'export const maiaConfigJsonSchema = () => ({ type: "object" });\n',
  );
};

/** A repository with the built protocol, agent and CLI of a release, as small files. @param {string} [version] */
const buildFixture = (version = "0.1.0-canary.7") => {
  const root = mkdtempSync(join(tmpdir(), "maia-reference-"));
  initializeFixtureRepository(root);
  writeFileSync(join(root, "package.json"), '{"type":"module"}\n');
  mkdirSync(join(root, "packages/protocol/dist/feature"), { recursive: true });
  writeAgentBuild(root);
  writeFileSync(
    join(root, "packages/protocol/dist/index.js"),
    'export const operationParametersJsonSchemas = () => ({ "a.first": { type: "object" } });\n',
  );
  writeFileSync(
    join(root, "packages/protocol/dist/feature/index.js"),
    `export const MAIA_FEATURE_OPERATIONS = [${JSON.stringify(operation("a.first"))}];\n`,
  );
  writeFileSync(
    join(root, "cli.mjs"),
    `console.log(process.argv.includes("--version") ? ${JSON.stringify(version)} : '{"result":{"commands":[]}}');\n`,
  );
  runIsolatedGit({ arguments: ["add", "."], cwd: root });
  runIsolatedGit({
    arguments: ["commit", "--quiet", "-m", "chore: fixture"],
    cwd: root,
  });
  const head = runIsolatedGit({
    arguments: ["rev-parse", "HEAD"],
    cwd: root,
  }).trim();
  return { head, root, version };
};

/** @param {string} root @param {ReadonlyArray<string>} options */
const write = (root, options) =>
  writeReferences({
    args: ["--cli", join(root, "cli.mjs"), ...options],
    root,
  });

/** @param {string} directory */
const filesOf = (directory) =>
  readdirSync(directory)
    .sort()
    .map((name) => [name, readFileSync(join(directory, name), "utf8")]);

void test("reads the three references from the built protocol, agent and CLI", async () => {
  const { root } = buildFixture();
  try {
    const sources = await readReferenceSources({
      cli: join(root, "cli.mjs"),
      root,
    });
    assert.deepEqual(sources.configSchema, { type: "object" });
    assert.deepEqual(sources.cliHelp, { result: { commands: [] } });
    assert.deepEqual(
      /** @type {{ operations: Array<{ method: string }> }} */ (
        sources.sdkApi
      ).operations.map(({ method }) => method),
      ["a.first"],
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("refuses a built agent that lacks the config schema export", async () => {
  const { root } = buildFixture();
  try {
    writeFileSync(join(root, "packages/agent/dist/index.js"), "export {};\n");
    await assert.rejects(
      readReferenceSources({ cli: join(root, "cli.mjs"), root }),
      /does not export maiaConfigJsonSchema/u,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("writes the three references, and a second run writes the same bytes", async () => {
  const { head, root, version } = buildFixture();
  const out = mkdtempSync(join(tmpdir(), "maia-reference-out-"));
  try {
    const directoryOptions = (/** @type {string} */ directory) => [
      "--directory",
      directory,
      "--sha",
      head,
      "--version",
      version,
    ];
    await write(root, directoryOptions(join(out, "one")));
    await write(root, directoryOptions(join(out, "two")));
    assert.equal(filesOf(join(out, "one")).length, 3);
    assert.deepEqual(filesOf(join(out, "one")), filesOf(join(out, "two")));
  } finally {
    rmSync(root, { force: true, recursive: true });
    rmSync(out, { force: true, recursive: true });
  }
});

void test("it refuses a commit or a version that is not the build", async () => {
  const { head, root, version } = buildFixture();
  const out = mkdtempSync(join(tmpdir(), "maia-reference-out-"));
  try {
    await assert.rejects(
      write(root, ["--directory", out, "--sha", sha, "--version", version]),
      /not the checked-out commit/u,
    );
    await assert.rejects(
      write(root, ["--directory", out, "--sha", head, "--version", "0.1.0"]),
      /not the built CLI version 0\.1\.0-canary\.7/u,
    );
    await assert.rejects(write(root, ["--directory", out]), /Expected --cli/u);
    assert.deepEqual(readdirSync(out), []);
  } finally {
    rmSync(root, { force: true, recursive: true });
    rmSync(out, { force: true, recursive: true });
  }
});
