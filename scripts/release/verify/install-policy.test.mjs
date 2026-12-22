import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import process from "node:process";
import test from "node:test";

import { parse } from "yaml";

import { repositoryRoot } from "../../dev/environment.mjs";
import { REQUIRED_PNPM_VERSION } from "../npm-packages.mjs";

import {
  installWorkspace,
  readPolicyBlocks,
  repositoryPolicy,
  shippedPolicy,
} from "./install-policy.mjs";

const rootText = readFileSync(
  join(repositoryRoot, "pnpm-workspace.yaml"),
  "utf8",
);

/** A workspace whose blocks pass, to vary one at a time. */
const valid = {
  allowBuilds: { esbuild: false },
  minimumReleaseAgeExclude: ["effect"],
  overrides: { ["tar@<8.0.2"]: "8.0.2" },
};

/** The policy blocks, as pnpm names its settings. */
const BLOCKS = [
  "allowBuilds",
  "minimumReleaseAgeExclude",
  "overrides",
  "patchedDependencies",
];

/** pnpm's environment, without settings an outer pnpm or npm passed down. */
const pnpmEnvironment = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !/^npm_config_/iu.test(name)),
);

/**
 * Runs the pinned pnpm in a directory and returns what it printed.
 * @param {string} directory @param {ReadonlyArray<string>} pnpmArguments
 */
const pnpmOutput = (directory, pnpmArguments) => {
  const result = spawnSync("pnpm", pnpmArguments, {
    cwd: directory,
    encoding: "utf8",
    env: pnpmEnvironment,
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
};

/**
 * pnpm's patch paths, which it resolves, as the file writes them.
 * @param {string} directory @param {Readonly<Record<string, string>>} patches
 */
const relativePatches = (directory, patches) =>
  Object.fromEntries(
    Object.entries(patches).map(([key, path]) => [
      key,
      relative(directory, path),
    ]),
  );

/**
 * A project that holds the file and runs the pinned pnpm.
 * @param {string} text the file
 */
const parityProject = (text) => {
  const directory = mkdtempSync(join(tmpdir(), "maia-policy-parity-"));
  writeFileSync(join(directory, "pnpm-workspace.yaml"), text);
  writeFileSync(
    join(directory, "package.json"),
    JSON.stringify({
      name: "policy-parity",
      packageManager: `pnpm@${REQUIRED_PNPM_VERSION}`,
      private: true,
    }),
  );
  return directory;
};

/**
 * The policy blocks pnpm itself reads from a pnpm-workspace.yaml, with
 * patch paths relative to it as the file writes them.
 * @param {string} text
 * @returns {Record<string, unknown>}
 */
const pnpmReads = (text) => {
  const directory = parityProject(text);
  try {
    assert.equal(pnpmOutput(directory, ["--version"]), REQUIRED_PNPM_VERSION);
    return Object.fromEntries(
      BLOCKS.flatMap((name) => {
        const output = pnpmOutput(directory, ["config", "get", name, "--json"]);
        if (output === "") return [];
        const value = /** @type {Record<string, string>} */ (
          JSON.parse(output)
        );
        return [
          [
            name,
            name === "patchedDependencies"
              ? relativePatches(directory, value)
              : value,
          ],
        ];
      }),
    );
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
};

/** A file in the forms the reader accepts, every block present. */
const accepted = [
  "overrides:",
  "  tar@<8.0.2: 8.0.2",
  '  "@google/genai>ws": 8.23.0',
  '  "@convex-dev/eslint-plugin>typescript": "-"',
  "allowBuilds:",
  "  esbuild: false",
  '  "@google/genai": true',
  "minimumReleaseAgeExclude:",
  "  - effect",
  '  - "@effect/*"',
  "patchedDependencies:",
  "  tar@8.0.2: patches/tar.patch",
  "",
].join("\n");

/**
 * Files pnpm reads differently from a plain reading of their text: a quoted
 * or escaped block name, a key or value pnpm reads as a number, a value
 * after two spaces.
 */
const misread = [
  `${rootText}"patchedDependencies":\n  tar@8.0.2: patches/tar.patch\n`,
  `${rootText}"patched\\u0044ependencies":\n  tar@8.0.2: patches/tar.patch\n`,
  ...[
    "1_0: 2.0.0",
    '"1_0": 2.0.0',
    "0b11: 2.0.0",
    "+1: 2.0.0",
    "tar:  8.0.2",
  ].map((entry) =>
    rootText.replace("\noverrides:\n", `\noverrides:\n  ${entry}\n`),
  ),
];

void test("reads every policy block as pnpm does, or refuses the file", () => {
  [rootText, accepted].forEach((text) => {
    assert.deepEqual(readPolicyBlocks(text), pnpmReads(text));
  });
  misread.forEach((text) => {
    const read = (() => {
      try {
        return readPolicyBlocks(text);
      } catch {
        return;
      }
    })();
    if (read !== undefined) assert.deepEqual(read, pnpmReads(text));
  });
});

void test("ships the repository's advisory overrides, its build refusals and Maia's own exemption", () => {
  const policy = repositoryPolicy();
  assert.ok(Object.keys(policy.overrides).length > 5);
  assert.equal(policy.overrides["tar@<8.0.2"], "8.0.2");
  assert.equal(policy.overrides["@google/genai>ws"], "8.23.0");
  assert.ok(Object.keys(policy.allowBuilds).length > 0);
  Object.values(policy.allowBuilds).forEach((allowed) => {
    assert.equal(allowed, false);
  });
  // Third-party packages keep pnpm's default wait; Maia's own skip it.
  assert.deepEqual(policy.minimumReleaseAgeExclude, ["@maiaos/*"]);
});

void test("refuses YAML forms it does not read rather than guess", () => {
  [
    "overrides: {tar: 8.0.2}\n",
    "overrides: &policy\n  tar: 8.0.2\n",
    "overrides:\n  tar: *version\n",
    "overrides:\n  <<: *base\n",
    "overrides:\n  tar: !!str 8.0.2\n",
    "overrides:\n  tar: |\n    8.0.2\n",
    "overrides:\n  tar: 8.0.2 # pinned\n",
    "overrides:\n  tar:\n    version: 8.0.2\n",
    "overrides:\n    tar: 8.0.2\n",
    "overrides:\n  tar: 8.0.2\noverrides:\n  glob: 14.0.6\n",
    "minimumReleaseAgeExclude:\n  effect\n",
    "minimumReleaseAgeExclude: [effect]\n",
    // A top-level key that is not plain may name a policy block.
    '"patchedDependencies":\n  tar@8.0.2: patches/tar.patch\n',
    '"patched\\u0044ependencies":\n  tar@8.0.2: patches/tar.patch\n',
    "'overrides':\n  tar: 8.0.2\n",
    "---\noverrides:\n  tar: 8.0.2\n",
    "? overrides\n",
  ].forEach((text) => {
    assert.throws(() => readPolicyBlocks(text), /pnpm-workspace\.yaml/u, text);
  });
});

/** Plain values a YAML parser does not read as the same string. */
const NOT_STRINGS = [
  "8.0",
  "8",
  "+8",
  "1e3",
  "0x1F",
  "0o17",
  ".inf",
  ".NaN",
  "~",
  "null",
  "NULL",
  "True",
  "FALSE",
  "? foo",
  "8.0.2   ",
  // pnpm's YAML reader takes underscores, binary and signed forms as numbers.
  "1_0",
  "1_0.5",
  "0b101",
  "-0x1F",
  "+0o17",
  "2026-12-18",
  // Two spaces after the colon, and plain values YAML refuses.
  " 8.0.2",
  "-",
  ":",
  "foo:",
];

void test("refuses a repeated key", () => {
  // A later handlebars line would otherwise shadow the advisory override.
  assert.throws(
    () =>
      readPolicyBlocks(
        "overrides:\n  handlebars: 4.7.10\n  handlebars: 4.7.8\n",
      ),
    /handlebars appears twice/u,
  );
  assert.throws(
    () => readPolicyBlocks('overrides:\n  tar: 8.0.2\n  "tar": 7.5.24\n'),
    /tar appears twice/u,
  );
});

void test("refuses a plain scalar a YAML parser reads as null, a boolean or a number", () => {
  NOT_STRINGS.forEach((value) => {
    const text = `overrides:\n  tar: ${value}\n`;
    assert.throws(() => readPolicyBlocks(text), /pnpm-workspace\.yaml/u, text);
  });
  [
    "? tar: 8.0.2",
    "~: 8.0.2",
    // A key pnpm reads as a number, plain or quoted.
    "1_0: 2.0.0",
    '"1_0": 2.0.0',
    "0b11: 2.0.0",
    '"0b11": 2.0.0',
    "+1: 2.0.0",
    '"-0x1F": 2.0.0',
  ].forEach((entry) => {
    const text = `overrides:\n  ${entry}\n`;
    assert.throws(() => readPolicyBlocks(text), /pnpm-workspace\.yaml/u, text);
  });
  ["true", " effect"].forEach((item) => {
    const text = `minimumReleaseAgeExclude:\n  - ${item}\n`;
    assert.throws(() => readPolicyBlocks(text), /pnpm-workspace\.yaml/u, text);
  });
  // Versions, ranges and quoted literals stay strings, as a parser reads them.
  assert.deepEqual(
    readPolicyBlocks(
      'overrides:\n  tar: 8.0.2\n  "glob@>=9.0.0 <14.0.6": 14.0.6\n  ws: "8"\n',
    ).overrides,
    { ["glob@>=9.0.0 <14.0.6"]: "14.0.6", tar: "8.0.2", ws: "8" },
  );
});

void test("fails closed on missing, empty or malformed overrides", () => {
  [
    { overrides: {} },
    { overrides: [] },
    { overrides: "tar" },
    { overrides: { tar: 8 } },
    { overrides: { tar: "" } },
  ].forEach((change) => {
    assert.throws(
      () => shippedPolicy({ ...valid, ...change }),
      /overrides/u,
      JSON.stringify(change),
    );
  });
  assert.throws(
    () => shippedPolicy({ ...valid, overrides: undefined }),
    /overrides/u,
  );
});

/** Override keys whose target is a release package. */
const RELEASE_PACKAGE_KEYS = [
  "@maiaos/protocol",
  "@maiaos/protocol@<2.0.0",
  "@maiaos/sdk>@maiaos/protocol",
  "some-tool>@maiaos/cli@1",
  // A `>` in a range is not pnpm's parent delimiter.
  "@maiaos/protocol@>=1.0.0 <2.0.0",
  "@maiaos/protocol@>0.0.0",
  "@maiaos/sdk>@maiaos/protocol@>=1.0.0",
  "@maiaos/protocol@1.0.0 || >1.5.0",
  // A character of two UTF-16 units before the delimiter.
  "@maiaos/sdk@1.0.0 || \u{1F600}>@maiaos/protocol",
];

void test("refuses an override that would replace a release package, through any selector", () => {
  RELEASE_PACKAGE_KEYS.forEach((key) => {
    assert.throws(
      () => shippedPolicy({ ...valid, overrides: { [key]: "1.0.0" } }),
      /release package/u,
      key,
    );
  });
  assert.throws(
    () =>
      shippedPolicy({
        ...valid,
        overrides: { ["some-tool>other>@maiaos/protocol"]: "1.0.0" },
      }),
    /more than one parent/u,
  );
  // A release package as the parent of a replaced dependency is fine.
  ["@maiaos/sdk>ws", "@maiaos/sdk@>=1.0.0>ws@>=8.0.0 <8.23.0"].forEach(
    (key) => {
      assert.deepEqual(
        shippedPolicy({ ...valid, overrides: { [key]: "8.23.1" } }).overrides,
        { [key]: "8.23.1" },
        key,
      );
    },
  );
});

void test("ships only build refusals, and refuses a value that is not a boolean", () => {
  assert.deepEqual(
    shippedPolicy({
      ...valid,
      allowBuilds: { esbuild: false, koffi: true },
    }).allowBuilds,
    { esbuild: false },
  );
  [{ allowBuilds: { esbuild: "false" } }, { allowBuilds: ["esbuild"] }].forEach(
    (change) => {
      assert.throws(
        () => shippedPolicy({ ...valid, ...change }),
        /allowBuilds/u,
      );
    },
  );
});

void test("ships Maia's own release-age exemption alone, whatever the repository exempts", () => {
  [["effect", "@earendil-works/pi-*"], [], undefined].forEach((exclude) => {
    assert.deepEqual(
      shippedPolicy({ ...valid, minimumReleaseAgeExclude: exclude })
        .minimumReleaseAgeExclude,
      ["@maiaos/*"],
    );
  });
});

void test("refuses an override that names this workspace's catalog or a dependency of it", () => {
  ["catalog:", "catalog:eslint", "$eslint"].forEach((spec) => {
    assert.throws(
      () => shippedPolicy({ ...valid, overrides: { eslint: spec } }),
      /names this workspace/u,
      spec,
    );
  });
});

void test("refuses patched dependencies, which an install project cannot carry", () => {
  assert.throws(
    () =>
      shippedPolicy({
        ...valid,
        patchedDependencies: { tar: "patches/tar.patch" },
      }),
    /patchedDependencies/u,
  );
  const read = readPolicyBlocks(
    "patchedDependencies:\n  tar: patches/tar.patch\n",
  );
  assert.throws(
    () => shippedPolicy({ ...valid, ...read }),
    /patchedDependencies/u,
  );
});

void test("writes the release pin over an override of the same key", () => {
  const policy = shippedPolicy({
    ...valid,
    overrides: { handlebars: "4.7.10", ["tar@<8.0.2"]: "8.0.2" },
  });
  const written = /** @type {Record<string, unknown>} */ (
    parse(installWorkspace(policy, { handlebars: "file:tarballs/h.tgz" }))
  );
  assert.deepEqual(written.overrides, {
    handlebars: "file:tarballs/h.tgz",
    ["tar@<8.0.2"]: "8.0.2",
  });
  assert.deepEqual(written.allowBuilds, { esbuild: false });
  assert.equal(written.minimumReleaseAge, undefined);
  assert.equal(written.packageImportMethod, "clone-or-copy");
});
