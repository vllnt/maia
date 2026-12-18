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

void test("refuses an override that would replace a release package, through any selector", () => {
  [
    "@maiaos/protocol",
    "@maiaos/protocol@<2.0.0",
    "@maiaos/sdk>@maiaos/protocol",
    "some-tool>@maiaos/cli@1",
  ].forEach((key) => {
    assert.throws(
      () => shippedPolicy({ ...valid, overrides: { [key]: "1.0.0" } }),
      /release package/u,
      key,
    );
  });
  // A release package as the parent of a replaced dependency is fine.
  assert.deepEqual(
    shippedPolicy({ ...valid, overrides: { ["@maiaos/sdk>ws"]: "8.23.1" } })
      .overrides,
    { ["@maiaos/sdk>ws"]: "8.23.1" },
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
