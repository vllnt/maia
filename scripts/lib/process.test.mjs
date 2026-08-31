import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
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

import { runChecked, runCommand, runIsolatedGit } from "./process.mjs";

/** @param {string} path */
const sha256File = (path) =>
  createHash("sha256").update(readFileSync(path)).digest("hex");

/** @param {string} root */
const initializeIsolatedRepository = (root) => {
  mkdirSync(root);
  runIsolatedGit({ arguments: ["init", "--quiet"], cwd: root });
  runIsolatedGit({
    arguments: ["config", "user.email", "tooling-test@example.invalid"],
    cwd: root,
  });
  runIsolatedGit({
    arguments: ["config", "user.name", "Maia tooling test"],
    cwd: root,
  });
  writeFileSync(join(root, "README.md"), "fixture\n");
  runIsolatedGit({ arguments: ["add", "README.md"], cwd: root });
  runIsolatedGit({
    arguments: ["commit", "--quiet", "-m", "fixture"],
    cwd: root,
  });
};

/** @param {{ after: (callback: () => void) => void }} context */
const createPairedRepositories = (context) => {
  const base = mkdtempSync(join(tmpdir(), "maia-process-git-isolation-"));
  context.after(() => {
    rmSync(base, { force: true, recursive: true });
  });
  const sentinel = join(base, "sentinel");
  const fixture = join(base, "fixture");
  initializeIsolatedRepository(sentinel);
  initializeIsolatedRepository(fixture);
  return {
    fixture,
    sentinel,
    sentinelConfig: join(sentinel, ".git", "config"),
  };
};

/** @param {string} sentinel */
const hostileLocatorEnvironment = (sentinel) =>
  Object.fromEntries([
    ["GIT_DIR", join(sentinel, ".git")],
    ["GIT_WORK_TREE", sentinel],
  ]);

/** @param {string} sentinel
 *  @returns {NodeJS.ProcessEnv} */
const hostileConfigParameterEnvironment = (sentinel) => {
  const gitDirectory = join(sentinel, ".git");
  return Object.fromEntries([
    ["GIT_ATTR_SOURCE", join(sentinel, ".gitattributes")],
    [
      "GIT_CONFIG_PARAMETERS",
      "'user.name=Injected Through Retained Parameter'",
    ],
    ["GIT_DEFAULT_HASH", "sha256"],
    ["GIT_DEFAULT_REF_FORMAT", "reftable"],
    ["GIT_GRAFT_FILE", join(gitDirectory, "info", "grafts")],
    ["GIT_IMPLICIT_WORK_TREE", sentinel],
    ["GIT_INDEX_FILE", join(gitDirectory, "index")],
    ["GIT_NAMESPACE", "hostile"],
    ["GIT_OBJECT_DIRECTORY", join(gitDirectory, "objects")],
    ["GIT_REPLACE_REF_BASE", "refs/replace"],
    ["GIT_SHALLOW_FILE", join(gitDirectory, "shallow")],
    ["GIT_TEMPLATE_DIR", join(sentinel, "template")],
  ]);
};

/** @param {string} path @param {string} body */
const writeExecutableHook = (path, body) => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, body, { mode: 0o755 });
  chmodSync(path, 0o755);
};

/**
 * @param {string} root
 * @param {Readonly<NodeJS.ProcessEnv>} environment
 * @param {boolean} isolated
 */
const initializeWithEnvironment = (root, environment, isolated) => {
  mkdirSync(root);
  return runCommand({
    arguments: ["init", "--quiet"],
    command: "git",
    cwd: root,
    environment,
    isolatedGit: isolated,
  });
};

/** @param {string} root */
const observeObjectFormat = (root) => {
  const parsed = runCommand({
    arguments: ["rev-parse", "--show-object-format"],
    command: "git",
    cwd: root,
    isolatedGit: true,
  });
  if (parsed.status === 0 && parsed.stdout.trim() !== "") {
    return parsed.stdout.trim();
  }
  const config = readFileSync(join(root, ".git", "config"), "utf8");
  return /objectformat\s*=\s*sha256/u.test(config) ? "sha256" : "sha1";
};

/** @param {string} root */
const observeRefFormat = (root) => {
  const parsed = runCommand({
    arguments: ["rev-parse", "--show-ref-format"],
    command: "git",
    cwd: root,
    isolatedGit: true,
  });
  if (parsed.status === 0 && parsed.stdout.trim() !== "") {
    return parsed.stdout.trim();
  }
  if (existsSync(join(root, ".git", "reftable"))) return "reftable";
  if (existsSync(join(root, ".git", "refs"))) return "files";
  return "unknown";
};

/**
 * @param {string} directory
 * @param {string} [prefix]
 * @returns {ReadonlyArray<string>}
 */
const listRelativeFiles = (directory, prefix = "") =>
  existsSync(directory)
    ? readdirSync(directory, { withFileTypes: true })
        .flatMap((entry) => {
          const relative =
            prefix === "" ? entry.name : `${prefix}/${entry.name}`;
          if (entry.isDirectory()) {
            return listRelativeFiles(join(directory, entry.name), relative);
          }
          return entry.isFile() ? [relative] : [];
        })
        .sort()
    : [];

/** @param {string} root */
const snapshotExternalGit = (root) => {
  const gitDirectory = join(root, ".git");
  const indexPath = join(gitDirectory, "index");
  const referencesDirectory = join(gitDirectory, "refs");
  return {
    config: sha256File(join(gitDirectory, "config")),
    head: sha256File(join(gitDirectory, "HEAD")),
    index: existsSync(indexPath) ? sha256File(indexPath) : "",
    objects: listRelativeFiles(join(gitDirectory, "objects")),
    references: Object.fromEntries(
      listRelativeFiles(referencesDirectory).map((relative) => [
        relative,
        sha256File(join(referencesDirectory, relative)),
      ]),
    ),
    worktrees: listRelativeFiles(join(gitDirectory, "worktrees")),
  };
};

void test("unisolated Git follows inherited locator variables", (context) => {
  const { fixture, sentinel, sentinelConfig } =
    createPairedRepositories(context);
  const before = sha256File(sentinelConfig);
  const result = runCommand({
    arguments: ["config", "user.name", "Unisolated leak"],
    command: "git",
    cwd: fixture,
    environment: hostileLocatorEnvironment(sentinel),
  });
  assert.equal(result.status, 0, result.stderr);
  assert.notEqual(sha256File(sentinelConfig), before);
  assert.match(readFileSync(sentinelConfig, "utf8"), /Unisolated leak/u);
});

void test("isolated Git option cannot follow inherited locator variables", (context) => {
  const { fixture, sentinel, sentinelConfig } =
    createPairedRepositories(context);
  const before = sha256File(sentinelConfig);
  const result = runCommand({
    arguments: ["config", "user.name", "Isolated fixture"],
    command: "git",
    cwd: fixture,
    environment: hostileLocatorEnvironment(sentinel),
    isolatedGit: true,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(sha256File(sentinelConfig), before);
  assert.equal(
    runIsolatedGit({
      arguments: ["config", "--local", "--get", "user.name"],
      cwd: fixture,
    }).trim(),
    "Isolated fixture",
  );
  assert.equal(
    runChecked({
      arguments: ["config", "--local", "--get", "user.name"],
      command: "git",
      cwd: sentinel,
      isolatedGit: true,
    }).trim(),
    "Maia tooling test",
  );
});

void test("unisolated Git observes injected GIT_CONFIG_PARAMETERS", (context) => {
  const { fixture } = createPairedRepositories(context);
  const result = runCommand({
    arguments: ["config", "--get", "user.name"],
    command: "git",
    cwd: fixture,
    environment: Object.fromEntries([
      [
        "GIT_CONFIG_PARAMETERS",
        "'user.name=Injected Through Retained Parameter'",
      ],
    ]),
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), "Injected Through Retained Parameter");
});

/** @param {{ fixture: string; sentinel: string }} roots */
const mutateFixtureThroughHostileConfig = ({ fixture, sentinel }) => {
  const environment = hostileConfigParameterEnvironment(sentinel);
  const observed = runIsolatedGit({
    arguments: ["config", "--get", "user.name"],
    cwd: fixture,
    environment,
  }).trim();
  runIsolatedGit({
    arguments: ["config", "user.name", "Isolated fixture"],
    cwd: fixture,
    environment,
  });
  runIsolatedGit({
    arguments: ["update-ref", "refs/heads/hostile-injection", "HEAD"],
    cwd: fixture,
    environment,
  });
  return observed;
};

/** @param {{ fixture: string; sentinel: string }} roots */
const assertExternalRepositoryUntouched = ({ fixture, sentinel }) => {
  assert.equal(
    runIsolatedGit({
      arguments: ["config", "--local", "--get", "user.name"],
      cwd: fixture,
    }).trim(),
    "Isolated fixture",
  );
  assert.equal(
    runIsolatedGit({
      arguments: ["config", "--local", "--get", "user.name"],
      cwd: sentinel,
    }).trim(),
    "Maia tooling test",
  );
  const sentinelRef = runCommand({
    arguments: [
      "show-ref",
      "--verify",
      "--quiet",
      "refs/heads/hostile-injection",
    ],
    command: "git",
    cwd: sentinel,
    isolatedGit: true,
  });
  assert.notEqual(sentinelRef.status, 0);
};

void test("isolated Git cannot observe injected config or mutate an external repo", (context) => {
  const { fixture, sentinel } = createPairedRepositories(context);
  const before = snapshotExternalGit(sentinel);
  const observed = mutateFixtureThroughHostileConfig({ fixture, sentinel });
  const after = snapshotExternalGit(sentinel);
  assert.equal(observed, "Maia tooling test");
  assert.deepEqual(after, before);
  assertExternalRepositoryUntouched({ fixture, sentinel });
});

/**
 * @param {{ after: (callback: () => void) => void }} context
 * @param {string} prefix
 */
const createDisposableRoot = (context, prefix) => {
  const base = mkdtempSync(join(tmpdir(), prefix));
  context.after(() => {
    rmSync(base, { force: true, recursive: true });
  });
  return base;
};

/** @param {string} template */
const ambientTemplateEnvironment = (template) =>
  Object.fromEntries([["GIT_TEMPLATE_DIR", template]]);

/** @param {string} isolatedRoot */
const commitEmptyIsolatedRevision = (isolatedRoot) => {
  runIsolatedGit({
    arguments: ["config", "user.email", "tooling-test@example.invalid"],
    cwd: isolatedRoot,
  });
  runIsolatedGit({
    arguments: ["config", "user.name", "Maia tooling test"],
    cwd: isolatedRoot,
  });
  runIsolatedGit({
    arguments: ["commit", "--allow-empty", "--quiet", "-m", "isolated"],
    cwd: isolatedRoot,
  });
};

/** @param {string} base */
const createAmbientTemplate = (base) => {
  const template = join(base, "template");
  writeExecutableHook(
    join(template, "hooks", "pre-commit"),
    "#!/bin/sh\nprintf 'ambient\\n' > hook-ran\n",
  );
  return template;
};

/** @param {string} base */
const assertTemplateHookIsolation = (base) => {
  const template = createAmbientTemplate(base);
  const environment = ambientTemplateEnvironment(template);
  const isolatedRoot = join(base, "isolated");
  const isolatedInit = initializeWithEnvironment(
    isolatedRoot,
    environment,
    true,
  );
  assert.equal(isolatedInit.status, 0, isolatedInit.stderr);
  assert.equal(
    existsSync(join(isolatedRoot, ".git", "hooks", "pre-commit")),
    false,
  );
  commitEmptyIsolatedRevision(isolatedRoot);
  assert.equal(existsSync(join(isolatedRoot, "hook-ran")), false);
  const unisolatedRoot = join(base, "unisolated");
  const unisolatedInit = initializeWithEnvironment(
    unisolatedRoot,
    environment,
    false,
  );
  assert.equal(unisolatedInit.status, 0, unisolatedInit.stderr);
  assert.match(
    readFileSync(join(unisolatedRoot, ".git", "hooks", "pre-commit"), "utf8"),
    /ambient/u,
  );
};

/**
 * @param {Readonly<{
 *   base: string,
 *   environment: Readonly<NodeJS.ProcessEnv>,
 *   observe: (root: string) => string,
 *   unsupportedPattern: RegExp,
 * }>} proof
 */
const assertIsolatedMatchesControlFormat = ({
  base,
  environment,
  observe,
  unsupportedPattern,
}) => {
  const controlRoot = join(base, "control");
  const isolatedRoot = join(base, "isolated");
  const unisolatedRoot = join(base, "unisolated");
  assert.equal(initializeWithEnvironment(controlRoot, {}, true).status, 0);
  assert.equal(
    initializeWithEnvironment(isolatedRoot, environment, true).status,
    0,
  );
  const controlFormat = observe(controlRoot);
  assert.equal(observe(isolatedRoot), controlFormat);
  const unisolated = initializeWithEnvironment(
    unisolatedRoot,
    environment,
    false,
  );
  if (unisolated.status === 0) {
    assert.equal(observe(isolatedRoot), controlFormat);
    return;
  }
  assert.match(
    `${unisolated.stderr}\n${unisolated.stdout}`,
    unsupportedPattern,
  );
};

/**
 * @param {Readonly<{
 *   environment: Readonly<NodeJS.ProcessEnv>,
 *   observe: (root: string) => string,
 *   root: string,
 *   unsupportedPattern: RegExp,
 * }>} probe
 */
const assertUnisolatedFormatObservation = ({
  environment,
  observe,
  root,
  unsupportedPattern,
}) => {
  const result = initializeWithEnvironment(root, environment, false);
  if (result.status === 0) {
    const format = observe(root);
    assert.equal(typeof format, "string");
    return;
  }
  assert.match(`${result.stderr}\n${result.stdout}`, unsupportedPattern);
};

void test("isolated Git ignores executable template hooks that unisolated Git copies", (context) => {
  assertTemplateHookIsolation(
    createDisposableRoot(context, "maia-process-git-template-"),
  );
});

void test("isolated Git keeps the control object format when GIT_DEFAULT_HASH is injected", (context) => {
  assertIsolatedMatchesControlFormat({
    base: createDisposableRoot(context, "maia-process-git-hash-"),
    environment: Object.fromEntries([["GIT_DEFAULT_HASH", "sha256"]]),
    observe: observeObjectFormat,
    unsupportedPattern: /sha256|hash|object.format|unknown|invalid/iu,
  });
});

void test("isolated Git keeps the control ref format when GIT_DEFAULT_REF_FORMAT is injected", (context) => {
  assertIsolatedMatchesControlFormat({
    base: createDisposableRoot(context, "maia-process-git-reftable-"),
    environment: Object.fromEntries([["GIT_DEFAULT_REF_FORMAT", "reftable"]]),
    observe: observeRefFormat,
    unsupportedPattern: /reftable|ref.format|unknown|invalid/iu,
  });
});

void test("unisolated Git still observes explicit hash, ref-format, and template inputs", (context) => {
  const base = createDisposableRoot(context, "maia-process-git-unisolated-");
  const templateRoot = join(base, "template-repo");
  const templateInit = initializeWithEnvironment(
    templateRoot,
    ambientTemplateEnvironment(createAmbientTemplate(base)),
    false,
  );
  assert.equal(templateInit.status, 0, templateInit.stderr);
  assert.match(
    readFileSync(join(templateRoot, ".git", "hooks", "pre-commit"), "utf8"),
    /ambient/u,
  );
  assertUnisolatedFormatObservation({
    environment: Object.fromEntries([["GIT_DEFAULT_HASH", "sha256"]]),
    observe: observeObjectFormat,
    root: join(base, "hash-repo"),
    unsupportedPattern: /sha256|hash|object.format|unknown|invalid/iu,
  });
  assertUnisolatedFormatObservation({
    environment: Object.fromEntries([["GIT_DEFAULT_REF_FORMAT", "reftable"]]),
    observe: observeRefFormat,
    root: join(base, "ref-repo"),
    unsupportedPattern: /reftable|ref.format|unknown|invalid/iu,
  });
});
