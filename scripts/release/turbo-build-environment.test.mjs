import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath, URL } from "node:url";

/**
 * turbo runs a task in strict environment mode: the task sees the variables
 * turbo.json declares for it (`env`, `globalEnv`, `globalPassThroughEnv`) and
 * drops the rest, so a build that reads an undeclared variable ships other
 * bytes without a sign. The publish build runs through turbo, so this test
 * reads the build scripts and configs of every task in its graph and fails on
 * a variable that task does not declare.
 */

const repositoryRoot = fileURLToPath(new URL("../..", import.meta.url));

/** @param {string} path */
const read = (path) => readFileSync(`${repositoryRoot}/${path}`, "utf8");

/** The build helpers every executable bundle shares. */
const SHARED_BUNDLE_FILES = [
  "scripts/lib/release-build.mjs",
  "scripts/lib/standalone-executable.mjs",
];

/**
 * The files each build task executes or configures, which is where its
 * environment reads live. The Windows helper build runs on a Windows host,
 * never in the publish graph, so no entry names it. A task that runs `tsc`
 * alone reads no variable and needs no entry.
 * @type {Readonly<Record<string, ReadonlyArray<string>>>}
 */
const BUILD_FILES = {
  "@maiaos/agent#build": ["packages/agent/scripts/build-managed-worker.mjs"],
  "@maiaos/cli#build": [
    ...SHARED_BUNDLE_FILES,
    "apps/cli/scripts/build-executable.mjs",
    "apps/cli/scripts/prune-library.mjs",
  ],
  "@maiaos/node#build": [
    ...SHARED_BUNDLE_FILES,
    "services/node/scripts/build-executable.mjs",
    "services/node/scripts/build-linux-process-host.mjs",
    "services/node/scripts/build-process-host.mjs",
    "services/node/scripts/bundle-panel.mjs",
    "services/node/scripts/native-host-plan.mjs",
    "services/node/scripts/prebuilt-process-host.mjs",
    "services/node/scripts/source-revision.mjs",
  ],
  "@maiaos/panel#build": ["apps/panel/vite.config.ts"],
  "@maiaos/protocol#build": [
    "scripts/quality/verify-protocol-public-declarations.mjs",
  ],
  "@maiaos/web#build": [
    "apps/web/next.config.ts",
    "apps/web/scripts/standalone.ts",
  ],
  "@maiaos/web-ui#build": ["packages/web-ui/scripts/build-styles.mjs"],
};

const STRINGS = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/gu;
const BRACKET_READ = /\b(?:process\.env|env|environment)\[["']([^"']+)["']\]/gu;
const DOT_READ = /\b(?:process\.env|env|environment)(?:\?\.|\.)(\w+)/gu;

/**
 * The names the code reads from an environment: `process.env.X`, `env.X` and
 * `environment.X` (a parameter, or an import of `node:process`), and their
 * bracket forms. Comments and string literals go first, so a name a comment
 * mentions, or a bundler define written as a string, is not a read.
 * @param {string} text
 * @returns {ReadonlyArray<string>}
 */
const environmentReads = (text) => {
  const code = text
    .replaceAll(/\/\*[\s\S]*?\*\//gu, "")
    .replaceAll(/\/\/[^\n]*/gu, "");
  const brackets = [...code.matchAll(BRACKET_READ)].map(([, name]) => name);
  const dots = [...code.replaceAll(STRINGS, '""').matchAll(DOT_READ)].map(
    ([, name]) => name,
  );
  return [...new Set([...brackets, ...dots].map(String))].toSorted();
};

/**
 * Whether `declared` lists `name`, directly or through a `PREFIX_*` wildcard.
 * @param {ReadonlyArray<string>} declared @param {string} name
 */
const declares = (declared, name) =>
  declared.some((entry) =>
    entry.endsWith("*") ? name.startsWith(entry.slice(0, -1)) : entry === name,
  );

/**
 * The variables each task reads without declaring them, as `task: NAME`.
 * @param {Readonly<Record<string, unknown>>} config the parsed turbo.json
 */
const undeclaredReads = (config) => {
  const tasks = /** @type {Record<string, { env?: string[] }>} */ (
    config.tasks
  );
  const global = [
    .../** @type {string[] | undefined} */ (config.globalEnv ?? []),
    .../** @type {string[] | undefined} */ (config.globalPassThroughEnv ?? []),
  ];
  return Object.entries(BUILD_FILES)
    .flatMap(([task, files]) => {
      const declared = [...global, ...(tasks[task]?.env ?? [])];
      return files
        .flatMap((file) => environmentReads(read(file)))
        .filter((name) => !declares(declared, name))
        .map((name) => `${task}: ${name}`);
    })
    .toSorted();
};

const turbo = /** @type {Record<string, unknown>} */ (
  JSON.parse(read("turbo.json"))
);

void test("every variable a published build task reads is declared on that task", () => {
  assert.deepEqual(undeclaredReads(turbo), []);
});

void test("reads the web build's variables from its config", () => {
  assert.deepEqual(environmentReads(read("apps/web/next.config.ts")), [
    "MAIA_SOURCE_REVISION",
    "MAIA_WEB_DIST_DIR",
    "MAIA_WEB_OUTPUT",
    "MAIA_WEB_PUBLIC_ORIGIN",
    "NODE_ENV",
  ]);
});

void test("fails on a turbo.json that declares what the build needed before this check", () => {
  const tasks = /** @type {Record<string, object>} */ (turbo.tasks);
  const before = {
    ...turbo,
    tasks: {
      ...tasks,
      ["@maiaos/cli#build"]: { env: ["MAIA_RELEASE_BUILD"] },
      ["@maiaos/node#build"]: { env: ["MAIA_RELEASE_BUILD"] },
      ["@maiaos/web#build"]: { env: ["NEXT_TELEMETRY_DISABLED"] },
    },
  };
  assert.deepEqual(undeclaredReads(before), [
    "@maiaos/cli#build: MAIA_CLI_BUILD_COMMIT",
    "@maiaos/cli#build: MAIA_RELEASE_VERSION",
    "@maiaos/node#build: MAIA_NODE_PREBUILT_DARWIN_PROCESS_HOST",
    "@maiaos/node#build: MAIA_NODE_PREBUILT_LINUX_PROCESS_HOST",
    "@maiaos/node#build: MAIA_RELEASE_VERSION",
    "@maiaos/node#build: MAIA_SOURCE_REVISION",
    "@maiaos/web#build: MAIA_SOURCE_REVISION",
    "@maiaos/web#build: MAIA_WEB_DIST_DIR",
    "@maiaos/web#build: MAIA_WEB_OUTPUT",
    "@maiaos/web#build: MAIA_WEB_PUBLIC_ORIGIN",
    "@maiaos/web#build: NODE_ENV",
  ]);
});

void test("a comment or a string that names a variable is not a read", () => {
  assert.deepEqual(
    environmentReads(
      [
        "// env.IN_COMMENT",
        "/** environment.IN_DOC */",
        '{ "process.env.IN_STRING": "1" }',
        "const a = process.env.READ;",
        'const b = environment["BRACKET"];',
      ].join("\n"),
    ),
    ["BRACKET", "READ"],
  );
});
