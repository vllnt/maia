import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, URL } from "node:url";

import { parse } from "yaml";

import { nativeProgramRoots, nativeProgramSteps } from "./native-programs.mjs";

const root = fileURLToPath(new URL("../../..", import.meta.url));

/** @param {string} path @returns {string} */
const read = (path) => readFileSync(join(root, path), "utf8");

/** @param {string} path @returns {Record<string, unknown>} */
const readYaml = (path) => {
  /** @type {unknown} */
  const parsed = parse(read(path));
  assert.ok(typeof parsed === "object" && parsed !== null, path);
  return /** @type {Record<string, unknown>} */ (parsed);
};

/** @param {string} path @returns {Record<string, unknown>} */
const readJson = (path) => {
  /** @type {unknown} */
  const parsed = JSON.parse(read(path));
  assert.ok(typeof parsed === "object" && parsed !== null, path);
  return /** @type {Record<string, unknown>} */ (parsed);
};

/**
 * @typedef {Readonly<{ "dependency-name": string; versions?: ReadonlyArray<string> }>} Ignore
 * @typedef {Readonly<{ "package-ecosystem": string; directory?: string; directories?: ReadonlyArray<string>; ignore?: ReadonlyArray<Ignore> }>} Update
 */

const updates = /** @type {ReadonlyArray<Update>} */ (
  readYaml(".github/dependabot.yml").updates
);

/** @param {Update} update @returns {ReadonlyArray<string>} */
const updateDirectories = (update) =>
  update.directories ??
  (update.directory === undefined ? [] : [update.directory]);

/** @param {Update} update @returns {boolean} */
const ignoresEffect = (update) =>
  (update.ignore ?? []).some(({ "dependency-name": name }) =>
    ["@effect/*", "effect"].includes(name),
  );

/** @param {string} directory @returns {ReadonlyArray<string>} */
const sourceFiles = (directory) =>
  readdirSync(directory).flatMap((entry) => {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return path.endsWith(".ts") ? [path] : [];
  });

void test("the root workspace excludes each native program, and nothing else", () => {
  const packages = /** @type {ReadonlyArray<string>} */ (
    readYaml("pnpm-workspace.yaml").packages
  );
  assert.deepEqual(
    packages.filter((glob) => glob.startsWith("!")),
    nativeProgramRoots.map((program) => `!${program}`),
  );
});

void test("each native program pins Effect exactly 4.0.0 in its own install root, under the repository's release-age policy", () => {
  nativeProgramRoots.forEach((program) => {
    const workspace = readYaml(`${program}/pnpm-workspace.yaml`);
    const catalog = /** @type {Record<string, string>} */ (workspace.catalog);
    assert.equal(catalog.effect, "4.0.0", program);
    assert.equal(catalog["@effect/platform-node-shared"], "4.0.0", program);
    assert.equal(catalog["@effect/vitest"], "4.0.0", program);
    assert.equal(workspace.minimumReleaseAge, 7 * 24 * 60, program);
    // Each entry carries a dated operator approval next to it in the file.
    assert.deepEqual(
      workspace.minimumReleaseAgeExclude,
      ["effect", "@effect/*", "@vllnt/*"],
      program,
    );
    // The lockfile resolves the pinned Effect and no other.
    const lock = read(`${program}/pnpm-lock.yaml`);
    assert.deepEqual(
      [...new Set(lock.match(/^ {2}effect@[^:(]+/gmu) ?? [])],
      ["  effect@4.0.0"],
      program,
    );
  });
});

void test("a native program reaches no Effect 4.1 module and no package of the workspace", () => {
  nativeProgramRoots.forEach((program) => {
    const manifest =
      /** @type {Record<string, Record<string, string> | undefined>} */ (
        readJson(`${program}/package.json`)
      );
    const declared = [
      ...Object.keys(manifest.dependencies ?? {}),
      ...Object.keys(manifest.devDependencies ?? {}),
    ];
    assert.deepEqual(
      declared.filter((name) => name.startsWith("@maiaos/")),
      [],
      program,
    );
    sourceFiles(join(root, program, "src")).forEach((file) => {
      assert.doesNotMatch(
        readFileSync(file, "utf8"),
        /from "(?:effect\/crypto\/|@maiaos\/)/u,
        file,
      );
    });
  });
});

void test("Dependabot holds Effect at 4.0.0 for the native programs alone", () => {
  // An ignore applies to the update entry that declares it, and an entry
  // reads the manifests of its own directories: the root entry reads the
  // root workspace, which excludes the native programs.
  const npm = updates.filter((update) => update["package-ecosystem"] === "npm");
  const workspaceEntry = npm.find((update) =>
    updateDirectories(update).includes("/"),
  );
  if (workspaceEntry === undefined) assert.fail("no npm entry reads /");
  assert.equal(ignoresEffect(workspaceEntry), false);
  const native = npm.filter(ignoresEffect);
  assert.equal(native.length, 1);
  const [nativeEntry] = native;
  if (nativeEntry === undefined) assert.fail("no entry holds Effect");
  assert.deepEqual(
    updateDirectories(nativeEntry),
    nativeProgramRoots.map((program) => `/${program}`),
  );
  assert.deepEqual(nativeEntry.ignore, [
    { "dependency-name": "effect", versions: [">4.0.0"] },
    { "dependency-name": "@effect/*", versions: [">4.0.0"] },
  ]);
});

void test("CI checks the native programs in the static checks job", () => {
  const workflow = readYaml(".github/workflows/ci.yml");
  const jobs =
    /** @type {Record<string, { steps: ReadonlyArray<{ name?: string; run?: string }> }>} */ (
      workflow.jobs
    );
  assert.ok(
    (jobs.static?.steps ?? []).some(
      ({ run }) => run === "pnpm native:programs",
    ),
  );
  const scripts = /** @type {Record<string, string>} */ (
    readJson("package.json").scripts
  );
  assert.equal(
    scripts["native:programs"],
    "node scripts/quality/native-gate/native-programs.mjs",
  );
});

void test("each native program installs from its frozen lockfile, then lints, typechecks and tests", () => {
  nativeProgramRoots.forEach((program) => {
    assert.ok(existsSync(join(root, program, "pnpm-lock.yaml")), program);
    assert.deepEqual(
      nativeProgramSteps(program).map((step) => step.slice(2).join(" ")),
      ["install --frozen-lockfile", "run lint", "run typecheck", "run test"],
    );
  });
});
