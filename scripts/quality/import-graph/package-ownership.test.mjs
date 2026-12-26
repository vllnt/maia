import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { repositoryRoot } from "../../dev/environment.mjs";
import { makeTemporaryDirectory } from "../../lib/temporary-directory.mjs";
import { buildGraph } from "../dependency-graph.mjs";

import {
  checkPackageOwnership,
  inspectOwnership,
  packageDirectories,
} from "./package-ownership.mjs";

/** @param {string} manifest JSON @param {string} [paths] JSON @returns {import("./package-ownership.mjs").Member} */
const member = (manifest, paths = "{}") => ({
  manifest: JSON.parse(manifest),
  paths: JSON.parse(paths),
  pathsBase: "",
});
const exportsJson =
  '"exports":{".":"./dist/index.js","./node":"./dist/node.js"}';
const members = new Map([
  ["packages/protocol", member(`{${exportsJson},"name":"@maiaos/protocol"}`)],
  [
    "packages/sdk",
    member(
      `{"dependencies":{"@maiaos/protocol":"1","effect":"1"},${exportsJson},"name":"@maiaos/sdk"}`,
      '{"@/*":["./*"]}',
    ),
  ],
  [
    "services/node",
    member(
      '{"dependencies":{"@maiaos/protocol":"1","effect":"1"},"devDependencies":{"@maiaos/sdk":"1"},"name":"@maiaos/node"}',
    ),
  ],
]);

/** @param {string} directory @param {string} manifest */
const withMember = (directory, manifest) =>
  new Map(members).set(directory, member(manifest));

/** @type {ReadonlyArray<readonly [string, string]>} */
const targets = [
  ["packages/protocol/src/index.ts", "export const p = 1;"],
  ["packages/protocol/src/node.ts", "export const n = 1;"],
];
/** @type {readonly [string, string]} */
const base = ["services/node/src/base.ts", 'import "@maiaos/sdk";'];

/** @param {string} path @param {string} text @param {ReadonlyMap<string, import("./package-ownership.mjs").Member>} [owners] */
const inspect = (path, text, owners = members) =>
  inspectOwnership(
    new Map([base, ...targets, /** @type {const} */ ([path, text])]),
    owners,
  );
const sdk = "packages/sdk/src/a.ts";

void test("declared imports, node builtins, aliases and self imports pass", () => {
  const text = [
    'import { x } from "effect";',
    'import "node:fs";',
    'import "path";',
    'import "@maiaos/protocol";',
    'import "@maiaos/protocol/node";',
  ].join("\n");
  assert.deepEqual(inspect(sdk, text), []);
});

void test("an undeclared import fails", () => {
  assert.match(
    inspect(sdk, 'import "left-pad";').join("\n"),
    /"left-pad", which package.json does not declare/u,
  );
});

void test("a devDependency import fails unless it is bundled", () => {
  const node = "services/node/src/a.ts";
  const owners = withMember(
    "services/node",
    '{"devDependencies":{"@maiaos/sdk":"1","esbuild":"1"},"name":"@maiaos/node"}',
  );
  assert.deepEqual(inspect(node, 'import "@maiaos/sdk";', owners), []);
  assert.match(
    inspect(node, 'import "esbuild";', owners).join("\n"),
    /"esbuild", which package.json does not declare/u,
  );
});

void test("a type-only import is held to the same rule", () => {
  assert.match(
    inspect(sdk, 'import type { T } from "left-pad";').join("\n"),
    /left-pad/u,
  );
});

void test("a stale bundled entry fails", () => {
  assert.match(
    inspectOwnership(new Map(), members).join("\n"),
    /bundled entry for @maiaos\/sdk is stale/u,
  );
});

void test("a workspace subpath that is not exported fails", () => {
  assert.match(
    inspect(sdk, 'import "@maiaos/protocol/nope";').join("\n"),
    /does not export/u,
  );
});

void test("test files are ignored", () => {
  assert.deepEqual(
    inspect("packages/sdk/src/a.test.ts", 'import "left-pad";'),
    [],
  );
});

void test("protocol imports no workspace package and sdk only protocol", () => {
  const owners = withMember(
    "packages/protocol",
    '{"dependencies":{"@maiaos/sdk":"1"},"name":"@maiaos/protocol"}',
  );
  const protocol = inspect(
    "packages/protocol/src/a.ts",
    'import "@maiaos/sdk";',
    owners,
  );
  assert.match(protocol.join("\n"), /may not depend on/u);
  const sdkOwners = withMember(
    "packages/sdk",
    '{"dependencies":{"@maiaos/node":"1"},"name":"@maiaos/sdk"}',
  );
  const sdkFindings = inspect(sdk, 'import "@maiaos/node";', sdkOwners);
  assert.match(sdkFindings.join("\n"), /may not depend on/u);
});

void test("a package never imports an app or a service", () => {
  const owners = withMember(
    "packages/other",
    '{"dependencies":{"@maiaos/node":"1"},"name":"@maiaos/other"}',
  );
  const findings = inspect(
    "packages/other/src/a.ts",
    'import "@maiaos/node";',
    owners,
  );
  assert.match(findings.join("\n"), /may not depend on/u);
});

void test("only the web app imports the extensions", () => {
  const extensions =
    '{"exports":{"./maia/board/extension.json":"./maia/board/extension.json"},"name":"@maiaos/extensions"}';
  const owners = withMember("extensions", extensions)
    .set(
      "apps/web",
      member(
        '{"dependencies":{"@maiaos/extensions":"1"},"name":"@maiaos/web"}',
      ),
    )
    .set(
      "apps/cli",
      member(
        '{"dependencies":{"@maiaos/extensions":"1"},"name":"@maiaos/cli"}',
      ),
    );
  const board = 'import "@maiaos/extensions/maia/board/extension.json";';
  assert.deepEqual(inspect("apps/web/src/a.ts", board, owners), []);
  assert.match(
    inspect("apps/cli/src/a.ts", board, owners).join("\n"),
    /imports extensions, which apps\/cli may not depend on/u,
  );
});

void test("extensions import only the protocol", () => {
  const sdkOwners = withMember(
    "extensions",
    '{"dependencies":{"@maiaos/sdk":"1"},"name":"@maiaos/extensions"}',
  );
  assert.match(
    inspect(
      "extensions/maia/board/a.ts",
      'import "@maiaos/sdk";',
      sdkOwners,
    ).join("\n"),
    /imports packages\/sdk, which extensions may not depend on/u,
  );
});

void test("a tsconfig alias to a package-shaped name fails", () => {
  const owners = new Map(members).set(
    "packages/sdk",
    member(
      '{"exports":{".":"./dist/index.js"},"name":"@maiaos/sdk"}',
      '{"left-pad":["./src/shim.ts"]}',
    ),
  );
  assert.match(
    inspect(sdk, 'import "left-pad";', owners).join("\n"),
    /imports a tsconfig alias/u,
  );
});

void test("a relative import into another workspace fails", () => {
  assert.match(
    inspect(sdk, 'import "../../protocol/src/index.js";').join("\n"),
    /by relative path/u,
  );
  assert.deepEqual(inspect(sdk, 'import "./b.js";'), []);
});

void test("a computed dynamic import fails in both tools", () => {
  const text = "export const load = (name: string) => import(name);";
  assert.match(inspect(sdk, text).join("\n"), /computed target/u);
  const { diagnostics } = buildGraph([sdk], () => text, {
    isExternal: () => true,
    workspaces: new Map(),
  });
  assert.match(
    diagnostics.join("\n"),
    /a.ts:1: a dynamic import has a computed/u,
  );
});

void test("an inherited property name is not a declared dependency", () => {
  assert.match(
    inspect(sdk, 'import "constructor";').join("\n"),
    /does not declare/u,
  );
});

void test("an export with a null target is not an export", () => {
  const owners = withMember(
    "packages/protocol",
    '{"exports":{".":null},"name":"@maiaos/protocol"}',
  );
  assert.match(
    inspect(sdk, 'import "@maiaos/protocol";', owners).join("\n"),
    /does not export/u,
  );
});

void test("packages are discovered from pnpm-workspace.yaml", () => {
  const directories = packageDirectories(repositoryRoot);
  assert.ok(directories.includes("apps/desktop"));
  assert.ok(directories.includes("services/host-prototype"));
});

void test("a directory a `!dir` pattern leaves out of the workspace is still a package, listed once", () => {
  const root = makeTemporaryDirectory(join(tmpdir(), "ws-patterns-")).path;
  ["apps/kept", "apps/left-out"].forEach((directory) => {
    mkdirSync(join(root, directory), { recursive: true });
    writeFileSync(join(root, directory, "package.json"), "{}\n");
  });
  writeFileSync(
    join(root, "pnpm-workspace.yaml"),
    'packages:\n  - apps/*\n  - "!apps/left-out"\n',
  );
  assert.deepEqual(packageDirectories(root), ["apps/kept", "apps/left-out"]);
});

void test("an unsupported workspace pattern is an error that names it", () => {
  const root = makeTemporaryDirectory(join(tmpdir(), "ws-patterns-")).path;
  mkdirSync(join(root, "apps"), { recursive: true });
  [
    "!apps/*",
    "!!apps/a",
    "apps/{a,b}",
    "apps/?",
    "apps/**",
    // Each directory has one spelling, so an exclusion always matches it.
    "!apps/b/",
    "apps/b/",
    "/apps/b",
    "!/apps/b",
    "apps//b",
    "./apps/b",
    "!apps/./b",
    "apps/../b",
    "!..",
  ].forEach((pattern) => {
    writeFileSync(
      join(root, "pnpm-workspace.yaml"),
      `packages:\n  - apps/*\n  - "${pattern}"\n`,
    );
    assert.throws(
      () => packageDirectories(root),
      (error) => error instanceof Error && error.message.includes(pattern),
    );
  });
});

void test("exports follow Node's subpath rules", () => {
  const conditional = withMember(
    "packages/protocol",
    '{"exports":{"import":"./dist/index.js","types":"./dist/index.d.ts"},"name":"@maiaos/protocol"}',
  );
  assert.deepEqual(inspect(sdk, 'import "@maiaos/protocol";', conditional), []);
  assert.match(
    inspect(sdk, 'import "@maiaos/protocol/sub";', conditional).join("\n"),
    /does not export/u,
  );
  const wildcard = withMember(
    "packages/protocol",
    '{"exports":{".":"./dist/index.js","./sub/*":"./dist/sub/*.js","./hidden":null},"name":"@maiaos/protocol"}',
  );
  assert.deepEqual(
    inspect(sdk, 'import "@maiaos/protocol/sub/a";', wildcard),
    [],
  );
  assert.match(
    inspect(sdk, 'import "@maiaos/protocol/hidden";', wildcard).join("\n"),
    /does not export/u,
  );
});

void test("the current tree passes", () => {
  assert.deepEqual(
    checkPackageOwnership({ root: repositoryRoot }).findings,
    [],
  );
});
