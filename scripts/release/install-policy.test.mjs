import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { parse } from "yaml";

import { repositoryRoot } from "../dev/environment.mjs";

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

void test("reads the repository's policy blocks as a YAML parser does", () => {
  const blocks = readPolicyBlocks(rootText);
  const parsed = /** @type {Record<string, unknown>} */ (parse(rootText));
  ["allowBuilds", "minimumReleaseAgeExclude", "overrides"].forEach((name) => {
    assert.deepEqual(blocks[name], parsed[name], name);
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
  assert.ok(policy.minimumReleaseAgeExclude.includes("@maiaos/*"));
  assert.ok(policy.minimumReleaseAgeExclude.includes("@earendil-works/pi-*"));
  ["scriptc", "@scriptc/*", "@vllnt/*"].forEach((tool) => {
    assert.equal(policy.minimumReleaseAgeExclude.includes(tool), false, tool);
  });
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
  ["? tar: 8.0.2", "~: 8.0.2"].forEach((entry) => {
    const text = `overrides:\n  ${entry}\n`;
    assert.throws(() => readPolicyBlocks(text), /pnpm-workspace\.yaml/u, text);
  });
  assert.throws(
    () => readPolicyBlocks("minimumReleaseAgeExclude:\n  - true\n"),
    /pnpm-workspace\.yaml/u,
  );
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

void test("ships each release-age exemption once, with Maia's own, and refuses one that is not a pattern", () => {
  assert.deepEqual(
    shippedPolicy({
      ...valid,
      minimumReleaseAgeExclude: ["effect", "@maiaos/*", "@vllnt/*", "effect"],
    }).minimumReleaseAgeExclude,
    ["effect", "@maiaos/*"],
  );
  [
    { minimumReleaseAgeExclude: "effect" },
    { minimumReleaseAgeExclude: [""] },
  ].forEach((change) => {
    assert.throws(
      () => shippedPolicy({ ...valid, ...change }),
      /minimumReleaseAgeExclude/u,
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
