import assert from "node:assert/strict";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, URL } from "node:url";

import { parse } from "yaml";

/**
 * pnpm 11 and later stop `pnpm add` when a dependency has an install script
 * the person has neither approved nor denied. The documented line that adds
 * `@maiaos/agent` to a project denies, by name, each such script in the
 * package's run-time closure, as this repository's own `allowBuilds` does:
 * the agent runs without them. A new dependency with an install script fails
 * here until both name it.
 */

const root = fileURLToPath(new URL("../..", import.meta.url));
const agentDirectory = join(root, "packages/agent");

/** @typedef {{ name: string; dependencies?: Record<string, string>; optionalDependencies?: Record<string, string>; peerDependencies?: Record<string, string>; scripts?: Record<string, string> }} Manifest */

/** The lifecycle scripts pnpm runs when it installs a package. */
const INSTALL_SCRIPTS = ["preinstall", "install", "postinstall"];

/**
 * @param {string} directory
 * @returns {Manifest}
 */
const readManifest = (directory) => {
  /** @type {Manifest} */
  const manifest = JSON.parse(
    readFileSync(join(directory, "package.json"), "utf8"),
  );
  return manifest;
};

/**
 * The installed directory of `name` as Node.js finds it from `directory`:
 * the nearest `node_modules/<name>` in it or an ancestor.
 * @param {string} directory
 * @param {string} name
 * @returns {string | undefined}
 */
const locate = (directory, name) => {
  const candidate = join(directory, "node_modules", name);
  if (existsSync(join(candidate, "package.json"))) {
    return realpathSync(candidate);
  }
  const parent = dirname(directory);
  return parent === directory ? undefined : locate(parent, name);
};

/**
 * The installed run-time closure of the package at `directory`, by real
 * directory: its dependencies, and the optional and peer dependencies found
 * in `node_modules`, recursively.
 * @param {string} directory
 * @param {ReadonlyMap<string, Manifest>} seen
 * @returns {ReadonlyMap<string, Manifest>}
 */
const closure = (directory, seen) => {
  if (seen.has(directory)) return seen;
  const manifest = readManifest(directory);
  const required = Object.keys(manifest.dependencies ?? {}).map((name) => {
    const located = locate(directory, name);
    assert.ok(located, `${manifest.name} needs ${name}; run pnpm install`);
    return located;
  });
  const optional = [
    ...Object.keys(manifest.optionalDependencies ?? {}),
    ...Object.keys(manifest.peerDependencies ?? {}),
  ].flatMap((name) => locate(directory, name) ?? []);
  /** @type {ReadonlyMap<string, Manifest>} */
  const withThis = new Map([...seen, [directory, manifest]]);
  return [...required, ...optional].reduce(
    (found, next) => closure(next, found),
    withThis,
  );
};

/**
 * Every package in the run-time closure of the package at `directory` that
 * has an install script, by name.
 * @param {string} directory
 * @returns {string[]}
 */
const packagesWithInstallScripts = (directory) => [
  ...new Set(
    [...closure(directory, new Map())]
      .filter(
        ([packageDirectory, manifest]) =>
          INSTALL_SCRIPTS.some(
            (script) => manifest.scripts?.[script] !== undefined,
          ) || existsSync(join(packageDirectory, "binding.gyp")),
      )
      .map(([, manifest]) => manifest.name)
      .sort(),
  ),
];

/**
 * The packages whose install scripts a documented `pnpm add` line for
 * `@maiaos/agent` denies with `--allow-build='!<name>'`.
 * @param {string} markdown
 * @returns {string[]}
 */
const deniedBuilds = (markdown) => {
  const line = markdown
    .split("\n")
    .find((text) => /^pnpm add (?!-g ).*@maiaos\/agent@canary$/.test(text));
  assert.ok(line, "the README documents the library install line");
  return [...line.matchAll(/--allow-build='!([^']+)'/g)]
    .map((match) => match[1] ?? "")
    .sort();
};

void test("the documented library install denies every install script in @maiaos/agent's closure", () => {
  const withScripts = packagesWithInstallScripts(agentDirectory);
  assert.ok(withScripts.length > 0, "the closure was walked");
  const readme = readFileSync(join(agentDirectory, "README.md"), "utf8");
  assert.deepEqual(deniedBuilds(readme), withScripts);
  /** @type {{ allowBuilds: Record<string, boolean> }} */
  const workspace = parse(
    readFileSync(join(root, "pnpm-workspace.yaml"), "utf8"),
  );
  assert.deepEqual(
    withScripts.filter((name) => workspace.allowBuilds[name] !== false),
    [],
    "the repository runs the agent with these scripts denied too",
  );
});

void test("reads the denied builds from the documented line alone", () => {
  assert.deepEqual(
    deniedBuilds(
      [
        "```sh",
        "pnpm add -g --allow-build='!left-out' @maiaos/agent@canary",
        "pnpm add --allow-build='!b-package' --allow-build='!@scope/a-package' @maiaos/agent@canary",
        "```",
      ].join("\n"),
    ),
    ["@scope/a-package", "b-package"],
  );
  assert.throws(() => deniedBuilds("pnpm add other@canary\n"));
});
