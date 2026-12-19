import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import { pathToFileURL } from "node:url";

import { repositoryRoot } from "../dev/environment.mjs";
import {
  initializeFixtureRepository,
  runCommand,
  runIsolatedGit,
} from "../lib/process.mjs";

import {
  checkLintCoverage,
  checkLintPolicy,
  coverageGrowth,
  inspectLintCoverage,
  inspectLintPolicy,
  sourceSizeLimitExceptions,
  staleCoverageEntries,
} from "./lint-policy.mjs";

/**
 * Wall-clock backstop for the bounded child, which loads TypeScript and parses
 * before it answers. The 128 MiB heap is what bounds hostile input; this
 * stops a hang. The child takes about 1 s at load 17-27 on a 12-CPU host, but
 * passed 10 s in a gate whose tooling suite ran 4x slower (335 s, not 77-119 s).
 */
const BOUNDED_CHILD_TIMEOUT_MS = 30_000;

const createRepository = () => {
  const root = mkdtempSync(join(tmpdir(), "maia-lint-policy-"));
  runIsolatedGit({ arguments: ["init", "--quiet"], cwd: root });
  return root;
};

/** @param {string} reference */
const workflowUsing = (reference) =>
  `jobs:\n  build:\n    steps:\n      - uses: ${reference}\n`;

/** @param {string} image @param {string} character */
const imageAtDigest = (image, character) =>
  `${image}@sha256:${character.repeat(64)}`;

/** @param {string} root */
const runPolicyInBoundedChild = (root) => {
  const hookUrl = pathToFileURL(
    join(repositoryRoot, "scripts", "hooks", "pre-commit.mjs"),
  ).href;
  const program = [
    `import { checkStagedLintPolicy } from ${JSON.stringify(hookUrl)};`,
    `try { checkStagedLintPolicy(${JSON.stringify(root)}); process.exitCode = 2; }`,
    'catch (error) { const message = error instanceof Error ? error.message : String(error); if (!message.includes("Staged file is too large")) throw error; process.stdout.write(message); }',
  ].join("\n");
  return runCommand({
    arguments: [
      "--max-old-space-size=128",
      "--input-type=module",
      "--eval",
      program,
    ],
    command: process.execPath,
    cwd: root,
    maximumBufferBytes: 64 * 1024,
    timeoutMilliseconds: BOUNDED_CHILD_TIMEOUT_MS,
  });
};

/** @param {string} root */
const runWorkingPolicyInBoundedChild = (root) => {
  const policyUrl = pathToFileURL(
    join(repositoryRoot, "scripts", "quality", "lint-policy.mjs"),
  ).href;
  const program = [
    `import { checkLintPolicy } from ${JSON.stringify(policyUrl)};`,
    `const findings = checkLintPolicy({ root: ${JSON.stringify(root)} });`,
    "if (findings.length === 0) process.exitCode = 2;",
    "else process.stdout.write(JSON.stringify(findings));",
  ].join("\n");
  return runCommand({
    arguments: [
      "--max-old-space-size=128",
      "--input-type=module",
      "--eval",
      program,
    ],
    command: process.execPath,
    cwd: root,
    maximumBufferBytes: 64 * 1024,
    timeoutMilliseconds: BOUNDED_CHILD_TIMEOUT_MS,
  });
};

void test("ignores tracked files deleted in the working tree", () => {
  const root = createRepository();
  try {
    const deletedPath = join(root, "deleted.ts");
    writeFileSync(deletedPath, "export const value = 1;\n");
    runIsolatedGit({
      arguments: ["add", "--", "deleted.ts"],
      cwd: root,
    });
    unlinkSync(deletedPath);

    assert.deepEqual(checkLintPolicy({ root }), []);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("rejects inline suppressions in source", () => {
  const directive = ["// eslint-", "disable-next-line"].join("");
  const findings = inspectLintPolicy([
    { content: `${directive}\nconst value = 1;`, path: "src/example.ts" },
  ]);
  assert.equal(findings.length, 1);
  const [message] = findings;
  assert.ok(message);
  assert.match(message, /inline ESLint configuration/u);
});

void test("fails a legacy file that gains an inline ESLint comment", () => {
  const directive = ["// eslint-", "disable-next-line"].join("");
  const legacy = new Map([["src/example.ts", 1]]);
  assert.deepEqual(
    inspectLintPolicy(
      [{ content: `${directive}\nconst a = 1;\n`, path: "src/example.ts" }],
      legacy,
    ),
    [],
  );
  assert.deepEqual(
    inspectLintPolicy(
      [
        {
          content: `${directive}\nconst a = 1;\n${directive}\nconst b = 2;\n`,
          path: "src/example.ts",
        },
      ],
      legacy,
    ),
    [
      "src/example.ts: 2 inline ESLint comments, more than the 1 scripts/quality/lint-coverage-baseline.json records; remove the new one",
    ],
  );
});

/** @param {string} path @param {string} lint */
const lintManifest = (path, lint) => ({
  content: JSON.stringify({ scripts: { lint } }),
  path,
});

const coverageProbePaths = [
  "scripts/check.mjs",
  "packages/sdk/src/index.ts",
  "packages/sdk/scripts/build.mjs",
  "packages/sdk/vitest.config.mjs",
  "packages/sdk/vitest.runner.mjs",
  "packages/sdk/README.md",
  "packages/web/app/page.tsx",
  "packages/web/vitest.runner.mjs",
  "packages/web/dist/index.js",
  "docs/example.ts",
];

const coverageProbeManifests = [
  lintManifest("package.json", "eslint scripts --max-warnings 0"),
  lintManifest("packages/sdk/package.json", "eslint src --max-warnings 0"),
  lintManifest("packages/web/package.json", "eslint . --max-warnings 0"),
];

void test("names each tracked source that no lint run covers", () => {
  // No list holds either runner: `eslint .` reaches packages/web's, so it
  // passes, and no lint run reaches packages/sdk's, so it fails.
  const findings = inspectLintCoverage(
    coverageProbePaths,
    coverageProbeManifests,
    { unlintedEntryFiles: new Set(["packages/sdk/vitest.config.mjs"]) },
  );
  assert.deepEqual(
    findings.map((message) => message.split(":")[0]),
    [
      "packages/sdk/scripts/build.mjs",
      "packages/sdk/vitest.runner.mjs",
      "packages/web/dist/index.js",
      "docs/example.ts",
    ],
  );
  assert.match(
    findings[1] ?? "",
    /a tool entry file that no lint run reaches, or that an ESLint config in its scope may ignore; .* only shrinks/u,
  );
  assert.match(
    findings[0] ?? "",
    /no required lint run covers this file; add its directory to the lint script in packages\/sdk\/package\.json/u,
  );
  assert.match(findings[3] ?? "", /the lint script in package\.json/u);
});

const reachedEntry = "packages/web/vitest.config.mjs";

/**
 * The findings for a tool entry file that `eslint .` reaches, under configs.
 * @param {ReadonlyArray<readonly [string, string]>} configs path and content
 */
const reachedEntryFindings = (configs) =>
  inspectLintCoverage(
    [reachedEntry],
    [lintManifest("packages/web/package.json", "eslint . --max-warnings 0")],
    { configs: configs.map(([path, content]) => ({ content, path })) },
  ).map((message) => message.split(":")[0]);

void test("passes a reached tool entry file that no ESLint config in its scope ignores", () => {
  assert.deepEqual(reachedEntryFindings([]), []);
  assert.deepEqual(
    reachedEntryFindings([
      ["eslint.config.mjs", 'export default [{ ignores: ["**/dist/**"] }];'],
      [
        "packages/other/eslint.config.mjs",
        'export default [{ ignores: ["vitest.config.mjs"] }];',
      ],
    ]),
    [],
  );
});

void test("names a reached tool entry file that an ESLint config in its scope may ignore", () => {
  /** @type {ReadonlyArray<readonly [string, string]>} */
  const mayIgnore = [
    [
      "packages/web/eslint.config.mjs",
      'export default [{ ignores: ["vitest.config.mjs"] }];',
    ],
    ["eslint.config.mjs", 'export default [{ ignores: ["**/*.mjs"] }];'],
    ["eslint.config.mjs", "export default [{ ignores }];"],
    [
      "packages/web/eslint.config.mjs",
      'export default [globalIgnores(["x"])];',
    ],
  ];
  assert.deepEqual(
    mayIgnore.map((config) => reachedEntryFindings([config])),
    mayIgnore.map(() => [reachedEntry]),
  );
});

const lintRunProbePaths = [
  "packages/glob/scripts/a.test.mjs",
  "packages/node/src/.hidden/b.test.ts",
  "packages/node/src/a.test.ts",
  "packages/node/src/a.ts",
  "packages/node/src/deep/b.test.ts",
  "packages/sdk/scripts/build.mjs",
  "packages/sdk/scripts/other.mjs",
  "packages/sdk/src/index.ts",
  "packages/web/build/page.ts",
  "packages/web/src/page.tsx",
];

const lintRunProbeManifests = [
  lintManifest("package.json", "eslint scripts --max-warnings 0"),
  lintManifest(
    "packages/glob/package.json",
    "eslint 'scripts/*.test.mjs' --max-warnings 0",
  ),
  lintManifest(
    "packages/node/package.json",
    "eslint src --ignore-pattern '**/*.test.*' --max-warnings 0 && eslint 'src/**/*.test.*' --max-warnings 0",
  ),
  lintManifest(
    "packages/sdk/package.json",
    "eslint src scripts/build.mjs --max-warnings 0",
  ),
  lintManifest("packages/web/package.json", "eslint . --max-warnings 0"),
];

void test("reads coverage from the lint script allow-list alone", () => {
  assert.deepEqual(
    inspectLintCoverage(lintRunProbePaths, lintRunProbeManifests).map(
      (message) => message.split(":")[0],
    ),
    [
      "packages/glob/package.json",
      "packages/sdk/scripts/other.mjs",
      "packages/web/build/page.ts",
    ],
  );
});

void test("names a lint script part outside the allow-list and its fix", () => {
  const findings = inspectLintPolicy([
    lintManifest(
      "packages/sdk/package.json",
      "eslint src '--ignore-pattern' 'src/secret/**' --max-warnings 0",
    ),
    lintManifest(
      "packages/web/package.json",
      "cd src && eslint . --max-warnings 0",
    ),
    lintManifest(
      "packages/cli/package.json",
      "eslint src --cache-location src/x.mjs --max-warnings 0",
    ),
  ]);
  const fix =
    'write each step as eslint with plain path targets, joined by " && ", and put exclusions in eslint.config ignores, which lint:policy checks';
  assert.deepEqual(
    findings.filter((message) => message.includes("cannot read exactly")),
    [
      `packages/sdk/package.json: lint holds '--ignore-pattern', which lint:policy cannot read exactly; ${fix}`,
      `packages/sdk/package.json: lint holds 'src/secret/**', which lint:policy cannot read exactly; ${fix}`,
      `packages/web/package.json: lint holds cd src, which lint:policy cannot read exactly; ${fix}`,
      `packages/cli/package.json: lint holds --cache-location src/x.mjs, which lint:policy cannot read exactly; ${fix}`,
    ],
  );
});

/** @param {string} root @param {Readonly<Record<string, number>>} inlineComments */
const writeCoverageBaseline = (root, inlineComments) => {
  mkdirSync(join(root, "scripts", "quality"), { recursive: true });
  writeFileSync(
    join(root, "scripts", "quality", "lint-coverage-baseline.json"),
    JSON.stringify({ inlineComments, unlintedEntryFiles: [] }),
  );
};

/** @param {string} base */
const ciBase = (base) => ({
  ["GITHUB_ACTIONS"]: "true",
  ["KNOWN_FAILURES_BASE"]: base,
});

void test("fails coverage baseline growth and a CI base it cannot read", () => {
  const root = mkdtempSync(join(tmpdir(), "maia-lint-coverage-growth-"));
  try {
    initializeFixtureRepository(root);
    writeCoverageBaseline(root, {});
    runIsolatedGit({ arguments: ["add", "--", "."], cwd: root });
    runIsolatedGit({
      arguments: ["commit", "--quiet", "-m", "base"],
      cwd: root,
    });
    const base = runIsolatedGit({
      arguments: ["rev-parse", "HEAD"],
      cwd: root,
    }).trim();
    assert.deepEqual(coverageGrowth(root, ciBase(base)).findings, []);

    writeCoverageBaseline(root, { "a.ts": 1 });
    assert.match(
      coverageGrowth(root, ciBase(base)).findings.join("\n"),
      /^scripts\/quality\/lint-coverage-baseline\.json: "inlineComments › a\.ts" is new since the base/u,
    );
    assert.match(
      coverageGrowth(root, ciBase("0".repeat(40))).findings.join("\n"),
      /^Shrink-only baselines: the base 0{40} is not in this clone/u,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

/** @param {string} root @param {string} sdkLint */
const writeCoverageProbe = (root, sdkLint) => {
  const files = [
    ["package.json", JSON.stringify({ scripts: { lint: "eslint scripts" } })],
    [
      "packages/sdk/package.json",
      JSON.stringify({ scripts: { lint: sdkLint } }),
    ],
    ["packages/sdk/src/index.ts", "export const value = 1;\n"],
    ["packages/sdk/scripts/build.mjs", "export const built = true;\n"],
  ];
  files.forEach(([path = "", content = ""]) => {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), content);
  });
};

const emptyCoverage = {
  inlineComments: new Map(),
  unlintedEntryFiles: new Set(),
};

void test("checks lint coverage over the tracked tree", () => {
  const root = createRepository();
  try {
    writeCoverageProbe(root, "eslint src --max-warnings 0");
    runIsolatedGit({ arguments: ["add", "--", "."], cwd: root });
    assert.deepEqual(
      checkLintCoverage(root, emptyCoverage).findings.map(
        (message) => message.split(":")[0],
      ),
      ["packages/sdk/scripts/build.mjs"],
    );

    writeCoverageProbe(root, "eslint src scripts --max-warnings 0");
    assert.deepEqual(checkLintCoverage(root, emptyCoverage).findings, []);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

const staleCoverageProbe = {
  inlineComments: new Map([
    ["a.ts", 2],
    ["b.ts", 1],
  ]),
  unlintedEntryFiles: new Set([
    "gone/vitest.config.mjs",
    "b.ts",
    "vitest.config.mjs",
  ]),
};

void test("fails coverage baseline entries that no longer hold", () => {
  const directive = ["// eslint-", "disable-next-line"].join("");
  const files = new Map([
    ["a.ts", `${directive}\n`],
    ["b.ts", "export {};\n"],
    ["vitest.config.mjs", "export default {};\n"],
  ]);
  const findings = staleCoverageEntries(
    staleCoverageProbe,
    new Set(files.keys()),
    (path) => files.get(path) ?? "",
  );
  assert.deepEqual(
    findings.map((message) => message.replace(/^[^:]+: /u, "")),
    [
      'remove "gone/vitest.config.mjs" from unlintedEntryFiles: it is not a tracked tool entry file',
      'remove "b.ts" from unlintedEntryFiles: it is not a tracked tool entry file',
      'lower "a.ts" in inlineComments to 1',
      'remove "b.ts" from inlineComments: it has no inline ESLint comment left',
    ],
  );
});

void test("rejects generic source-root declaration dumping grounds", () => {
  const findings = inspectLintPolicy([
    {
      content: "export const value = 1;",
      path: "apps/client/src/constants.ts",
    },
    {
      content: "export type Value = string;",
      path: "packages/sdk/src/types.ts",
    },
    { content: "export {};", path: "services/node/src/shared.ts" },
    { content: "export {};", path: "packages/sdk/src/helpers/index.ts" },
    { content: "export {};", path: "packages/sdk/src/Types.d.ts" },
    {
      content: "export const limit = 1;",
      path: "services/node/src/storage/policy.ts",
    },
    {
      content: 'export * from "./local-node.js";',
      path: "packages/protocol/src/index.ts",
    },
  ]);
  assert.deepEqual(findings, [
    "apps/client/src/constants.ts: source-root dumping grounds are forbidden; use the semantic owner",
    "packages/sdk/src/types.ts: source-root dumping grounds are forbidden; use the semantic owner",
    "services/node/src/shared.ts: source-root dumping grounds are forbidden; use the semantic owner",
    "packages/sdk/src/helpers/index.ts: source-root dumping grounds are forbidden; use the semantic owner",
    "packages/sdk/src/Types.d.ts: source-root dumping grounds are forbidden; use the semantic owner",
  ]);
});

const zodSourceEntries = [
  {
    content: 'import { z } from "zod";\nexport const schema = z.string();',
    path: "packages/protocol/src/capability.ts",
  },
  {
    content: 'import schema from "zod";\nexport const value = schema.string();',
    path: "packages/sdk/src/schema.test.ts",
  },
  {
    content:
      'import * as schemas from "zod/v4";\nexport const value = schemas.string();',
    path: "services/node/src/schema.ts",
  },
  {
    content: 'export * as schemas from "zod/mini";',
    path: "apps/client/src/schema.ts",
  },
  {
    content: "const schemas = await import(`zod/${variant}`);",
    path: "packages/sdk/src/dynamic.ts",
  },
  {
    content: '// import { z } from "zod";\nexport const value = 1;',
    path: "packages/sdk/src/comment.ts",
  },
  {
    content: 'import * as Schema from "effect/Schema";',
    path: "packages/protocol/src/effect-schema.ts",
  },
];

const zodSourceFindings = [
  "packages/protocol/src/capability.ts: Zod imports are forbidden; use Effect Schema",
  "packages/sdk/src/schema.test.ts: Zod imports are forbidden; use Effect Schema",
  "services/node/src/schema.ts: Zod imports are forbidden; use Effect Schema",
  "apps/client/src/schema.ts: Zod imports are forbidden; use Effect Schema",
  "packages/sdk/src/dynamic.ts: Zod imports are forbidden; use Effect Schema",
];

const clientArchitectureEntries = [
  {
    content: 'import { invoke } from "@tauri-apps/api/core";',
    path: "apps/client/src/features/session/native.ts",
  },
  {
    content: 'import { createNodeClient } from "@maiaos/sdk/node";',
    path: "apps/client/src/bootstrap/node.ts",
  },
  {
    content: 'import { readFile } from "node:fs/promises";',
    path: "apps/client/src/features/filesystem/read.ts",
  },
  {
    content: 'export { value } from "../../../../services/node/src/index.js";',
    path: "apps/client/src/features/session/authority.ts",
  },
  {
    content: 'import { View } from "react-native";',
    path: "apps/client/src/features/session/view.tsx",
  },
];

void test("rejects Zod imports across workspace source", () => {
  assert.deepEqual(inspectLintPolicy(zodSourceEntries), zodSourceFindings);
});

const zodImport = 'import { z } from "zod";\nexport const schema = z.string();';

/** @param {Record<string, unknown>} manifest */
const webManifest = (manifest) => ({
  content: JSON.stringify({
    ...manifest,
    scripts: { lint: "eslint . --max-warnings 0" },
  }),
  path: "apps/web/package.json",
});

void test("allows Zod in the web UI spec adapter and its exact web dependency", () => {
  assert.deepEqual(
    inspectLintPolicy([
      { content: zodImport, path: "apps/web/src/spec/catalog.ts" },
      { content: zodImport, path: "apps/web/src/spec/renderer.tsx" },
      webManifest({ dependencies: { zod: "4.6.7" } }),
    ]),
    [],
  );
});

void test("refuses Zod outside the adapter's files and the exact web dependency", () => {
  const sources = [
    "apps/web/src/threads/schema.ts",
    "apps/web/src/spec/nested/schema.ts",
    "apps/client/src/spec/schema.ts",
  ];
  const manifests = [
    webManifest({ dependencies: { zod: "^4.6.7" } }),
    webManifest({ devDependencies: { zod: "4.6.7" } }),
    webManifest({ dependencies: { validator: "npm:zod@4.6.7", zod: "4.6.7" } }),
    {
      ...webManifest({ dependencies: { zod: "4.6.7" } }),
      path: "apps/cli/package.json",
    },
  ];
  assert.deepEqual(
    inspectLintPolicy([
      ...sources.map((path) => ({ content: zodImport, path })),
      ...manifests,
    ]),
    [
      ...sources.map(
        (path) => `${path}: Zod imports are forbidden; use Effect Schema`,
      ),
      ...manifests.map(
        ({ path }) => `${path}: must not declare Zod; use Effect Schema`,
      ),
    ],
  );
});

void test("requires a static protocol runtime schema graph", () => {
  const findings = inspectLintPolicy([
    {
      content: 'const local = await import("./local.js");',
      path: "packages/protocol/src/dynamic.ts",
    },
    {
      content: 'const local = await import("./local.js");',
      path: "packages/protocol/src/index.test.ts",
    },
  ]);
  assert.deepEqual(findings, [
    "packages/protocol/src/dynamic.ts: protocol runtime modules require a static schema graph",
  ]);
});

void test("rejects native authority and direct node transports in the client renderer", () => {
  const findings = inspectLintPolicy(clientArchitectureEntries);
  assert.deepEqual(findings, [
    "apps/client/src/features/session/native.ts: client renderer must use client-core/platform ports instead of @tauri-apps/api/core",
    "apps/client/src/bootstrap/node.ts: client renderer must use client-core/platform ports instead of @maiaos/sdk/node",
    "apps/client/src/features/filesystem/read.ts: client renderer must use client-core/platform ports instead of node:fs/promises",
    "apps/client/src/features/session/authority.ts: client renderer must use client-core/platform ports instead of ../../../../services/node/src/index.js",
  ]);
});

void test("keeps text English only", () => {
  const findings = inspectLintPolicy([
    {
      content: "Le nœud est prêt, mais il faut aussi lancer le serveur.\n",
      path: "docs/setup.md",
    },
    {
      content: 'const label = "Voici le fichier utilisateur";\n',
      path: "apps/cli/src/label.ts",
    },
    {
      content:
        "Pour the comment into the Bonjour resolver; pay attention to the café sample.\n",
      path: "docs/english.md",
    },
    {
      content: "aussi: true\n",
      path: "pnpm-lock.yaml",
    },
  ]);
  assert.deepEqual(findings, [
    "docs/setup.md: English only; French words: aussi, mais, nœud",
    "apps/cli/src/label.ts: English only; French words: fichier, utilisateur, voici",
  ]);
});

void test("admits the SDK and Tauri only at the Desktop edge", () => {
  const findings = inspectLintPolicy([
    {
      content: 'import { invoke } from "@tauri-apps/api/core";',
      path: "apps/client/src/platform/desktop/native.ts",
    },
    {
      content: 'import { connect } from "@maiaos/sdk";',
      path: "apps/client/src/platform/desktop/node.ts",
    },
    {
      content: 'import { readFile } from "node:fs/promises";',
      path: "apps/client/src/platform/desktop/read.ts",
    },
    {
      content: 'import { connect } from "@maiaos/sdk";',
      path: "apps/client/src/platform/desktop-like/node.ts",
    },
  ]);
  assert.deepEqual(findings, [
    "apps/client/src/platform/desktop/read.ts: client renderer must use client-core/platform ports instead of node:fs/promises",
    "apps/client/src/platform/desktop-like/node.ts: client renderer must use client-core/platform ports instead of @maiaos/sdk",
  ]);
});

void test("keeps Expo platform modules out of shared UI", () => {
  assert.deepEqual(
    inspectLintPolicy([
      {
        content: 'import * as SecureStore from "expo-secure-store";',
        path: "apps/client/src/ui/credential.ts",
      },
      {
        content: 'import { View } from "react-native";',
        path: "apps/client/src/ui/view.tsx",
      },
    ]),
    [
      "apps/client/src/ui/credential.ts: shared UI must not import Expo platform module expo-secure-store",
    ],
  );
});

void test("rejects Zod dependency declarations and catalog entries", () => {
  const findings = inspectLintPolicy([
    {
      content: JSON.stringify({
        dependencies: { zod: "catalog:" },
        scripts: { lint: "eslint src --max-warnings 0" },
      }),
      path: "packages/protocol/package.json",
    },
    {
      content: "packages: []\ncatalog:\n  effect: 4.0.0\n  zod: 4.4.3\n",
      path: "pnpm-workspace.yaml",
    },
  ]);
  assert.deepEqual(findings, [
    "packages/protocol/package.json: must not declare Zod; use Effect Schema",
    "pnpm-workspace.yaml: must not add Zod dependency authority; use Effect Schema",
  ]);
});

void test("rejects Zod package and named-catalog aliases", () => {
  assert.deepEqual(
    inspectLintPolicy([
      {
        content: JSON.stringify({
          dependencies: { validator: "npm:zod@4.4.3" },
          scripts: { lint: "eslint src --max-warnings 0" },
        }),
        path: "packages/protocol/package.json",
      },
      {
        content:
          'import { z } from "validator";\nexport const schema = z.string();',
        path: "packages/protocol/src/aliased-schema.ts",
      },
      {
        content:
          "packages: []\ncatalogs:\n  legacy:\n    effect: 4.0.0-beta.106\n    validator: npm:zod@4.4.3\n",
        path: "pnpm-workspace.yaml",
      },
    ]),
    [
      "packages/protocol/package.json: must not declare Zod; use Effect Schema",
      "pnpm-workspace.yaml: must not add Zod dependency authority; use Effect Schema",
    ],
  );
});

void test("takes tsc from the catalog's TypeScript 7 alias", () => {
  const lint = '"lint":"eslint src --max-warnings 0"';
  assert.deepEqual(
    inspectLintPolicy([
      {
        content: `{"devDependencies":{"typescript":"6.0.3"},"scripts":{${lint},"typecheck":"tsc --noEmit"}}`,
        path: "apps/expo/package.json",
      },
      {
        content: `{"dependencies":{"@typescript/native":"npm:typescript@7.0.2"},"scripts":{${lint},"test":"tsc6 --noEmit && tscx"}}`,
        path: "packages/pinned/package.json",
      },
      {
        content:
          'packages: []\ncatalog:\n  "@typescript/native": 7.0.2\n  typescript: 6.0\n',
        path: "pnpm-workspace.yaml",
      },
    ]),
    [
      "apps/expo/package.json: runs tsc, so it must declare @typescript/native through the catalog",
      "apps/expo/package.json: must declare typescript and @typescript/native only through the catalog",
      "packages/pinned/package.json: must declare typescript and @typescript/native only through the catalog",
      "pnpm-workspace.yaml: catalog typescript must alias @typescript/typescript6, whose only bin is tsc6",
      "pnpm-workspace.yaml: catalog @typescript/native must alias typescript@7",
    ],
  );
});

/** @param {string} typecheck */
const typeCheckScriptFindings = (typecheck) =>
  inspectLintPolicy([
    {
      content: JSON.stringify({
        scripts: { lint: "eslint src --max-warnings 0", typecheck },
      }),
      path: "packages/example/package.json",
    },
  ]).length;

void test("recognizes each script form that runs tsc", () => {
  const runs = [
    "npx tsc",
    "pnpm exec tsc --noEmit",
    "next lint &&tsc",
    "(tsc)",
    "tsc&&next build",
    "node_modules/.bin/tsc",
  ];
  const other = ["tsc6 --noEmit", "tscx", "vue-tsc", "node scripts/tsc.mjs"];
  assert.deepEqual(runs.map(typeCheckScriptFindings), [1, 1, 1, 1, 1, 1]);
  assert.deepEqual(other.map(typeCheckScriptFindings), [0, 0, 0, 0]);
});

void test("accepts the side-by-side TypeScript 7 and TypeScript 6 API pins", () => {
  assert.deepEqual(
    inspectLintPolicy([
      {
        content:
          '{"devDependencies":{"@typescript/native":"catalog:","typescript":"catalog:"},"scripts":{"build":"rm -rf dist && tsc --project tsconfig.build.json","lint":"eslint src --max-warnings 0"}}',
        path: "packages/compiled/package.json",
      },
      {
        content:
          '{"dependencies":{"@typescript/native":"catalog:"},"scripts":{"lint":"eslint src --max-warnings 0","start":"tsc --watch"}}',
        path: "packages/watched/package.json",
      },
      {
        content:
          'packages: []\ncatalog:\n  "@typescript/native": npm:typescript@7.0.2\n  typescript: npm:@typescript/typescript6@6.0.2\n',
        path: "pnpm-workspace.yaml",
      },
    ]),
    [],
  );
});

void test("rejects YAML aliases in workspace dependency policy", () => {
  assert.deepEqual(
    inspectLintPolicy([
      {
        content:
          "packages: []\nforbidden: &validation\n  zod: 4.4.3\ncatalog: *validation\n",
        path: "pnpm-workspace.yaml",
      },
    ]),
    ["pnpm-workspace.yaml: YAML aliases are forbidden in policy inputs"],
  );
});

void test("rejects Zod overrides and package-extension injection", () => {
  const message =
    "pnpm-workspace.yaml: must not add Zod dependency authority; use Effect Schema";
  assert.deepEqual(
    inspectLintPolicy([
      {
        content: "packages: []\noverrides:\n  validator: npm:zod@4.4.3\n",
        path: "pnpm-workspace.yaml",
      },
    ]),
    [message],
  );
  assert.deepEqual(
    inspectLintPolicy([
      {
        content:
          'packages: []\npackageExtensions:\n  "@maiaos/protocol@*":\n    dependencies:\n      zod: 4.4.3\n',
        path: "pnpm-workspace.yaml",
      },
    ]),
    [message],
  );
});

void test("reads the workspace catalog from working and staged policy", () => {
  const root = createRepository();
  try {
    const path = join(root, "pnpm-workspace.yaml");
    const forbidden = "packages: []\ncatalog:\n  validator: npm:zod@4.4.3\n";
    const allowed = "packages: []\ncatalog:\n  effect: 4.0.0-beta.106\n";
    writeFileSync(path, forbidden);
    assert.deepEqual(checkLintPolicy({ root }), [
      "pnpm-workspace.yaml: must not add Zod dependency authority; use Effect Schema",
    ]);

    runIsolatedGit({
      arguments: ["add", "pnpm-workspace.yaml"],
      cwd: root,
    });
    writeFileSync(path, allowed);
    assert.deepEqual(checkLintPolicy({ root, staged: true }), [
      "pnpm-workspace.yaml: must not add Zod dependency authority; use Effect Schema",
    ]);
    assert.deepEqual(checkLintPolicy({ root }), []);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

const architectureConfigNames = [
  "sourceOrganization",
  "effectBoundaries",
  "testQuality",
  "projectServiceOnly",
];

/** One finding per canonical architecture config the file does not compose. @param {string} path */
const missingArchitecture = (path) =>
  architectureConfigNames.map(
    (name) => `${path}: must import and compose the canonical ${name} config`,
  );

/** Imports of every canonical architecture config from a config at `prefix`. @param {string} prefix */
const architectureImports = (prefix) =>
  [
    ["sourceOrganization", "source-organization"],
    ["effectBoundaries", "effect-boundaries"],
    ["testQuality", "test-quality"],
    ["projectServiceOnly", "project-service"],
  ]
    .map(
      ([name, folder]) =>
        `import { ${name ?? ""} } from "${prefix}scripts/eslint/${folder ?? ""}/index.mjs";`,
    )
    .join("\n");

const architectureElements = architectureConfigNames.join(", ");

void test("requires the shared floor and forbids local rule overrides", () => {
  const findings = inspectLintPolicy([
    {
      content: "export default [{ rules: { semi: 'off' } }];",
      path: "eslint.config.mjs",
    },
  ]);
  assert.deepEqual(findings, [
    ...missingArchitecture("eslint.config.mjs"),
    "eslint.config.mjs: must compose an @vllnt/eslint-config profile",
    "eslint.config.mjs: local rule overrides are forbidden",
  ]);
});

void test("rejects an imported but unused shared profile", () => {
  const findings = inspectLintPolicy([
    {
      content:
        'import { nodejs } from "@vllnt/eslint-config/nodejs";\nexport default [];',
      path: "eslint.config.mjs",
    },
  ]);
  assert.deepEqual(findings, [
    ...missingArchitecture("eslint.config.mjs"),
    "eslint.config.mjs: must compose an @vllnt/eslint-config profile",
  ]);
});

const workspaceConfig = "packages/example/eslint.config.mjs";
const nodeProfile = 'import { nodejs } from "@vllnt/eslint-config/nodejs";';

void test("workspace configs require a used canonical architecture import", () => {
  const path = workspaceConfig;
  const profile = nodeProfile;
  const canonical = architectureImports("../../");
  [
    `${profile} export default [...nodejs];`,
    `${profile} ${canonical} export default [...nodejs];`,
    `${profile} import { ${architectureElements} } from "./relaxed.mjs"; export default [...nodejs, ${architectureElements}];`,
    `${profile} ${canonical} export default [...nodejs, ${architectureConfigNames.map((name) => `"${name}"`).join(", ")}];`,
  ].forEach((content) => {
    assert.deepEqual(
      inspectLintPolicy([{ content, path }]),
      missingArchitecture(path),
    );
  });
});

void test("workspace configs compose every canonical architecture config", () => {
  const path = workspaceConfig;
  const profile = nodeProfile;
  const canonical = architectureImports("../../");
  assert.deepEqual(
    inspectLintPolicy([
      {
        content: `${profile} ${canonical} export default [...nodejs, sourceOrganization, testQuality, projectServiceOnly];`,
        path,
      },
    ]),
    [`${path}: must import and compose the canonical effectBoundaries config`],
  );
  assert.deepEqual(
    inspectLintPolicy([
      {
        content: `${profile} ${canonical} export default [...nodejs, ${architectureElements}];`,
        path,
      },
    ]),
    [],
  );
});

void test("rejects source ignores and alternate config flags", () => {
  const findings = inspectLintPolicy([
    {
      content:
        'import { nodejs } from "@vllnt/eslint-config/nodejs";\nexport default [{ ignores: ["src/**"] }, ...nodejs];',
      path: "eslint.config.mjs",
    },
    {
      content: JSON.stringify({
        scripts: {
          lint: "eslint src --config relaxed.mjs --max-warnings 0",
        },
      }),
      path: "packages/example/package.json",
    },
  ]);
  assert.deepEqual(findings, [
    ...missingArchitecture("eslint.config.mjs"),
    "eslint.config.mjs: forbidden ignore pattern: src/**",
    "packages/example/package.json: lint contains a forbidden bypass",
    'packages/example/package.json: lint holds --config, which lint:policy cannot read exactly; write each step as eslint with plain path targets, joined by " && ", and put exclusions in eslint.config ignores, which lint:policy checks',
  ]);
});

void test("allows a config file outside the TypeScript project to be ignored", () => {
  const canonical = architectureImports("../../");
  const config = (/** @type {string} */ ignored) =>
    inspectLintPolicy([
      {
        content: `${nodeProfile} ${canonical} export default [{ ignores: ["dist/**", "eslint.config.mjs", "${ignored}"] }, ...nodejs, ${architectureElements}];`,
        path: workspaceConfig,
      },
    ]);
  assert.deepEqual(config("vitest.config.mjs"), []);
  assert.deepEqual(config("vitest.runner.mjs"), []);
  assert.deepEqual(config(".next/**"), []);
  assert.deepEqual(config(".next-dev/**"), []);
  assert.deepEqual(config("out/**"), []);
  assert.deepEqual(config("next-env.d.ts"), []);
  assert.deepEqual(config("vitest.setup.mjs"), [
    `${workspaceConfig}: forbidden ignore pattern: vitest.setup.mjs`,
  ]);
});

void test("requires zero-warning workspace lint scripts", () => {
  const findings = inspectLintPolicy([
    {
      content: JSON.stringify({ scripts: { lint: "eslint src" } }),
      path: "packages/example/package.json",
    },
  ]);
  assert.deepEqual(findings, [
    "packages/example/package.json: lint must enforce --max-warnings 0",
  ]);
});

/** The policy findings of one JSON file with these compiler options. @param {string} path @param {Record<string, boolean>} compilerOptions */
const compilerOptionFindings = (path, compilerOptions) =>
  inspectLintPolicy([
    { content: JSON.stringify({ compilerOptions }, undefined, 2), path },
  ]);

void test("rejects a project that turns off a type check the shared preset turns on", () => {
  const path = "packages/example/tsconfig.build.json";
  const turnsOff = (/** @type {string} */ flag) =>
    `${path}: turns off ${flag}, which the shared TypeScript preset turns on`;
  assert.deepEqual(
    compilerOptionFindings(path, {
      exactOptionalPropertyTypes: false,
      noImplicitReturns: false,
    }),
    [turnsOff("exactOptionalPropertyTypes"), turnsOff("noImplicitReturns")],
  );
  assert.deepEqual(
    compilerOptionFindings(path, { noImplicitOverride: false }),
    [turnsOff("noImplicitOverride")],
  );
  assert.deepEqual(
    compilerOptionFindings(path, {
      exactOptionalPropertyTypes: true,
      noEmit: false,
    }),
    [],
  );
  assert.deepEqual(
    compilerOptionFindings("packages/example/settings.json", {
      exactOptionalPropertyTypes: false,
    }),
    [],
  );
});

void test("requires immutable full-SHA pins for external workflow actions", () => {
  const findings = inspectLintPolicy([
    {
      content: [
        "jobs:",
        "  build:",
        "    steps:",
        "      - { uses: actions/checkout@3d3c42e5aac5ba805825a76410c181273ba90b1 }",
        '      - { "uses": "actions/setup-node@v7" }',
        '      - uses: "docker://alpine:3.23"',
        `      - uses: "docker://alpine@${"e".repeat(40)}"`,
        "  reusable:",
        "    uses: organization/repository/.github/workflows/build.yml@main",
      ].join("\n"),
      path: ".github/workflows/ci.yml",
    },
  ]);
  assert.deepEqual(findings, [
    ".github/workflows/ci.yml: external action actions/checkout@3d3c42e5aac5ba805825a76410c181273ba90b1 must use a full 40-character lowercase commit SHA or immutable lowercase sha256 container digest",
    ".github/workflows/ci.yml: external action actions/setup-node@v7 must use a full 40-character lowercase commit SHA or immutable lowercase sha256 container digest",
    ".github/workflows/ci.yml: external action docker://alpine:3.23 must use a full 40-character lowercase commit SHA or immutable lowercase sha256 container digest",
    `.github/workflows/ci.yml: external action docker://alpine@${"e".repeat(40)} must use a full 40-character lowercase commit SHA or immutable lowercase sha256 container digest`,
    ".github/workflows/ci.yml: external action organization/repository/.github/workflows/build.yml@main must use a full 40-character lowercase commit SHA or immutable lowercase sha256 container digest",
  ]);
});

void test("accepts immutable, local, and container workflow actions", () => {
  const findings = inspectLintPolicy([
    {
      content: [
        "jobs:",
        "  build:",
        "    steps:",
        '      - { "uses": "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1" }',
        '      - uses: "./actions/local"',
        `      - uses : "docker://alpine@sha256:${"a".repeat(64)}"`,
      ].join("\n"),
      path: ".github/workflows/ci.yaml",
    },
  ]);
  assert.deepEqual(findings, []);
});

void test("ignores data fields named uses outside action reference paths", () => {
  const findings = inspectLintPolicy([
    {
      content: [
        "jobs:",
        "  build:",
        "    env: { uses: harmless-data }",
        "    steps:",
        "      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
        "        with: { uses: cache-key }",
      ].join("\n"),
      path: ".github/workflows/context.yml",
    },
    {
      content: [
        "inputs:",
        "  uses: { description: harmless-data }",
        "runs: { using: node24, main: index.js }",
      ].join("\n"),
      path: "actions/local/action.yml",
    },
  ]);
  assert.deepEqual(findings, []);
});

void test("inspects external actions nested in a local action manifest", () => {
  const findings = inspectLintPolicy([
    {
      content: [
        'name: "Local action"',
        "runs:",
        '  using: "composite"',
        "  steps:",
        "    - { uses: external/action@main }",
      ].join("\n"),
      path: "actions/local/action.yml",
    },
  ]);
  assert.deepEqual(findings, [
    "actions/local/action.yml: external action external/action@main must use a full 40-character lowercase commit SHA or immutable lowercase sha256 container digest",
  ]);
});

void test("requires immutable Docker action images", () => {
  const findings = inspectLintPolicy([
    {
      content: "runs: { using: docker, image: docker://debian:stretch-slim }",
      path: "actions/mutable/action.yml",
    },
    {
      content: "runs: { using: docker, image: docker://evil/Dockerfile }",
      path: "actions/dockerfile-image/action.yml",
    },
    {
      content: `runs: { using: docker, image: "docker://${imageAtDigest("debian", "b")}" }`,
      path: "actions/immutable/action.yml",
    },
    {
      content: `runs: { using: docker, image: "${imageAtDigest("debian", "c")}" }`,
      path: "actions/immutable-name/action.yml",
    },
    {
      content: "runs: { using: docker, image: ./containers/Dockerfile }",
      path: "actions/local/action.yml",
    },
  ]);
  assert.deepEqual(findings, [
    "actions/mutable/action.yml: Docker action image docker://debian:stretch-slim must use a local Dockerfile path or immutable lowercase sha256 digest",
    "actions/dockerfile-image/action.yml: Docker action image docker://evil/Dockerfile must use a local Dockerfile path or immutable lowercase sha256 digest",
  ]);
});

void test("requires immutable workflow container images", () => {
  const findings = inspectLintPolicy([
    {
      content: [
        "jobs:",
        "  build:",
        "    container: node:24",
        "    services:",
        "      database: { image: postgres:18 }",
      ].join("\n"),
      path: ".github/workflows/mutable-images.yml",
    },
    {
      content: [
        "jobs:",
        "  build:",
        `    container: { image: "${imageAtDigest("node", "c")}" }`,
        "    services:",
        `      database: { image: "${imageAtDigest("postgres", "d")}" }`,
      ].join("\n"),
      path: ".github/workflows/immutable-images.yml",
    },
  ]);
  assert.deepEqual(findings, [
    ".github/workflows/mutable-images.yml: job container image node:24 must use an immutable lowercase sha256 digest",
    ".github/workflows/mutable-images.yml: service container image postgres:18 must use an immutable lowercase sha256 digest",
  ]);
});

void test("rejects aliases and malformed action policy YAML", () => {
  const findings = inspectLintPolicy([
    {
      content: "steps: &shared\n  - uses: ./local\ncopy: *shared\n",
      path: ".github/workflows/alias.yml",
    },
    {
      content: "steps: [\n",
      path: ".github/workflows/malformed.yml",
    },
  ]);
  assert.equal(findings.length, 2);
  assert.match(findings[0] ?? "", /YAML aliases are forbidden/u);
  assert.match(findings[1] ?? "", /invalid YAML/u);
});

void test("rejects multiple YAML documents", () => {
  const findings = inspectLintPolicy([
    {
      content: `${workflowUsing("./local")}---\n${workflowUsing("external/action@main")}`,
      path: ".github/workflows/multiple.yml",
    },
  ]);
  assert.deepEqual(findings, [
    ".github/workflows/multiple.yml: must contain exactly one YAML document",
  ]);
});

void test("bounds semantic YAML traversal", () => {
  const findings = inspectLintPolicy([
    {
      content: `steps:\n${"  - uses: ./local\n".repeat(4000)}`,
      path: ".github/workflows/large-tree.yml",
    },
  ]);
  assert.deepEqual(findings, [
    ".github/workflows/large-tree.yml: YAML policy input exceeds the 10000-node limit",
  ]);
});

void test("reads workflow policy from the staged index", () => {
  const root = createRepository();
  try {
    const directory = join(root, ".github", "workflows");
    mkdirSync(directory, { recursive: true });
    const path = join(directory, "ci.yml");
    writeFileSync(path, workflowUsing("external/action@main"));
    runIsolatedGit({
      arguments: ["add", ".github/workflows/ci.yml"],
      cwd: root,
    });
    writeFileSync(
      path,
      workflowUsing("external/action@aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"),
    );
    assert.equal(checkLintPolicy({ root, staged: true }).length, 1);

    runIsolatedGit({
      arguments: ["add", ".github/workflows/ci.yml"],
      cwd: root,
    });
    writeFileSync(path, workflowUsing("external/action@main"));
    assert.deepEqual(checkLintPolicy({ root, staged: true }), []);
    assert.equal(checkLintPolicy({ root }).length, 1);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("bounds working policy files before reading content", () => {
  const root = createRepository();
  try {
    const directory = join(root, ".github", "workflows");
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "ci.yml"), "x".repeat(80 * 1024 + 1));
    assert.throws(() => checkLintPolicy({ root }), /Policy file is too large/u);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("rejects pathological YAML before parsing under a bounded heap", () => {
  const root = createRepository();
  try {
    const directory = join(root, ".github", "workflows");
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "ci.yml"), `[${"0,".repeat(1_000_000)}0]`);
    runIsolatedGit({
      arguments: ["add", ".github/workflows/ci.yml"],
      cwd: root,
    });
    const result = runPolicyInBoundedChild(root);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Staged file is too large/u);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("bounds protocol AST parsing before hostile input can exhaust it", () => {
  const root = createRepository();
  try {
    const directory = join(root, "packages", "protocol", "src", "nested");
    mkdirSync(directory, { recursive: true });
    const path = join(directory, "hostile.ts");
    writeFileSync(path, `${"(".repeat(20_000)}0${")".repeat(20_000)}`);
    const result = runWorkingPolicyInBoundedChild(root);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /could not be parsed safely/u);

    writeFileSync(path, "x".repeat(64 * 1024 + 1));
    assert.throws(() => checkLintPolicy({ root }), /Policy file is too large/u);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

const protocolIndex = "packages/protocol/src/index.ts";

/** @param {string} path @param {number} bytes */
const sizeFindings = (path, bytes) =>
  inspectLintPolicy([{ content: "x".repeat(bytes), path }]).filter((finding) =>
    finding.includes("KiB"),
  );

/** @param {string} path @param {number} kib */
const findingsAroundLimit = (path, kib) => [
  sizeFindings(path, kib * 1024),
  sizeFindings(path, kib * 1024 + 1),
];

/** @param {string} path @param {number} kib */
const protocolFindingsOver = (path, kib) => [
  [],
  [
    `${path}: workspace source exceeds the ${String(kib)} KiB policy limit`,
    `${path}: protocol runtime source exceeds the ${String(kib)} KiB limit`,
  ],
];

const otherProtocolSources = [
  "packages/protocol/src/index.mts",
  "packages/protocol/src/operations.ts",
  "packages/protocol/src/nested/index.ts",
];

void test("gives the protocol package's root index, and no other source, a 96 KiB limit", () => {
  assert.deepEqual(
    [...sourceSizeLimitExceptions],
    [[protocolIndex, 96 * 1024]],
  );
  assert.deepEqual(
    findingsAroundLimit(protocolIndex, 96),
    protocolFindingsOver(protocolIndex, 96),
  );
  assert.deepEqual(
    otherProtocolSources.map((path) => findingsAroundLimit(path, 64)),
    otherProtocolSources.map((path) => protocolFindingsOver(path, 64)),
  );
  assert.deepEqual(findingsAroundLimit("packages/sdk/src/index.ts", 64), [
    [],
    [
      "packages/sdk/src/index.ts: workspace source exceeds the 64 KiB policy limit",
    ],
  ]);
});

void test("reads the protocol package's root index up to its own limit and no further", () => {
  const root = createRepository();
  try {
    const directory = join(root, "packages", "protocol", "src");
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "index.ts"), "x".repeat(96 * 1024));
    assert.deepEqual(
      checkLintPolicy({ root }).filter((finding) => finding.includes("KiB")),
      [],
    );
    writeFileSync(join(directory, "index.ts"), "x".repeat(96 * 1024 + 1));
    assert.throws(() => checkLintPolicy({ root }), /Policy file is too large/u);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("accepts shared profiles and strict lint scripts", () => {
  const findings = inspectLintPolicy([
    {
      content: `import { nodejs } from "@vllnt/eslint-config/nodejs";\n${architectureImports("./")}\nexport default [...nodejs, ${architectureElements}];`,
      path: "eslint.config.mjs",
    },
    {
      content: JSON.stringify({
        scripts: { lint: "eslint src --max-warnings 0" },
      }),
      path: "packages/example/package.json",
    },
  ]);
  assert.deepEqual(findings, []);
});

void test("the legacy baseline only shrinks", async () => {
  const { applyLintPolicyBaseline } = await import("./lint-policy.mjs");
  const baseline = ["a.ts: old finding", "b.ts: old finding"];
  assert.deepEqual(
    applyLintPolicyBaseline(baseline, baseline, { partial: false }),
    [],
  );
  assert.deepEqual(
    applyLintPolicyBaseline([...baseline, "c.ts: new finding"], baseline, {
      partial: false,
    }),
    ["c.ts: new finding"],
  );
  assert.match(
    applyLintPolicyBaseline(["a.ts: old finding"], baseline, {
      partial: false,
    })[0] ?? "",
    /remove the resolved legacy finding "b\.ts: old finding"/u,
  );
  assert.deepEqual(
    applyLintPolicyBaseline(["a.ts: old finding"], baseline, { partial: true }),
    [],
  );
});

void test("an extension's folder and the extensions manifest are held to the workspace rules", () => {
  assert.deepEqual(
    inspectLintPolicy([
      { content: "export {};", path: "extensions/maia/board/utils/index.ts" },
      { content: "export {};", path: "extensions/maia/board/views/board.ts" },
      {
        content: "x".repeat(65 * 1024),
        path: "extensions/maia/board/views/large.ts",
      },
      {
        content: JSON.stringify({ name: "@maiaos/extensions", private: true }),
        path: "extensions/package.json",
      },
      { content: "x".repeat(65 * 1024), path: "extensions/maia/loose.ts" },
      { content: "export {};", path: "extensions/maia/utils/index.ts" },
      { content: "{}", path: "extensions/maia/board/package.json" },
    ]),
    [
      "extensions/maia/board/utils/index.ts: source-root dumping grounds are forbidden; use the semantic owner",
      "extensions/maia/board/views/large.ts: workspace source exceeds the 64 KiB policy limit",
      "extensions/package.json: must define a lint script",
    ],
  );
});

void test("the working policy refuses a file an extension does not declare; the staged one leaves it to the full run", () => {
  const root = createRepository();
  try {
    const folder = join(root, "extensions/maia/board");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "stray.ts"), "export {};\n");
    assert.deepEqual(checkLintPolicy({ root }), [
      "extensions/maia/board/extension.json: is missing; add it with the extension's id and the views it declares",
    ]);
    assert.deepEqual(checkLintPolicy({ root, staged: true }), []);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
