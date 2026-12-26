import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { initializeFixtureRepository } from "../../lib/process.mjs";
import { checks as manifestChecks } from "../arch/architecture-manifest.mjs";

import {
  checkArchitecturePageDrift,
  checkDocumentationDrift,
} from "./documentation-drift.mjs";

const desktopReadmePath = "apps/desktop/README.md";
const desktopMethodsPath = "apps/desktop/src-tauri/src/node/node_methods.rs";
const desktopHandlersPath = "apps/desktop/src-tauri/src/lib.rs";
const interactionReadmePath = "packages/protocol/src/interaction/README.md";
const presentationReadmePath = "packages/protocol/src/presentation/README.md";
const requestMethodsPath =
  "packages/protocol/src/local-node/node-api/methods.ts";

/** @typedef {ReadonlyArray<readonly [string, string]>} FixtureFiles */

/** @param {ReadonlyArray<string>} lines */
const text = (lines) => `${lines.join("\n")}\n`;

/** @param {number} methods */
const desktopMethodsSource = (methods) =>
  text([
    `const DESKTOP_NODE_METHODS: [(&str, DesktopRisk); ${String(methods)}] = [`,
    ...Array.from(
      { length: methods },
      (_, index) =>
        `    ("project.method-${String(index)}", DesktopRisk::Consequential),`,
    ),
    "];",
    'const NATIVE_CONFIRMATION_EXEMPT_METHODS: [&str; 1] = ["project.method-0"];',
  ]);

/** @param {string} states The operation count the README states. */
const desktopReadme = (states) =>
  text([
    "- **Narrow native bridge.** Three Tauri commands (`node_request`, and",
    "  the two [dictation](#dictation) commands).",
    `  \`node_request\` admits only the ${states} operations whose protocol`,
    "  feature descriptor allows it. Registry parity pins this exact one-method",
    "  exemption.",
  ]);

const desktopHandlers = text([
  "tauri::generate_handler![",
  "    node::node_bridge::node_request,",
  "    voice::dictation_bridge::dictation_start,",
  "    voice::dictation_bridge::dictation_finish",
  "]",
]);

/** @param {Readonly<{ methods: number; states: string }>} counts @returns {FixtureFiles} */
const desktopFiles = ({ methods, states }) => [
  [desktopReadmePath, desktopReadme(states)],
  [desktopMethodsPath, desktopMethodsSource(methods)],
  [desktopHandlersPath, desktopHandlers],
];

/** @returns {FixtureFiles} */
const protocolFiles = () => [
  [
    interactionReadmePath,
    text([
      "The registries include all 2 methods.",
      "Registry metadata classifies all two methods as human-only.",
    ]),
  ],
  [
    requestMethodsPath,
    text([
      "export const LOCAL_NODE_REQUEST_METHODS = [",
      '  "interaction.list",',
      '  "interaction.show",',
      '  "presentation.catalog.show",',
      '  "presentation.session-list.show",',
      '  "run.list",',
      "] as const;",
    ]),
  ],
  [
    presentationReadmePath,
    "All two methods are human-only, non-receipted reads.\n",
  ],
];

/**
 * Documents that state what their sources hold: two Desktop operations, three
 * Tauri commands (two for dictation), one confirmation exemption, and two
 * request methods for each of interaction and presentation.
 * @param {FixtureFiles} overrides
 * @returns {FixtureFiles}
 */
const consistentFiles = (overrides) => [
  ...[...desktopFiles({ methods: 2, states: "2" }), ...protocolFiles()].filter(
    ([path]) => !overrides.some(([replaced]) => replaced === path),
  ),
  ...overrides,
];

/** @param {string} root @param {FixtureFiles} entries */
const writeFiles = (root, entries) => {
  entries.forEach(([path, content]) => {
    const target = join(root, ...path.split("/"));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  });
};

/**
 * @param {FixtureFiles} overrides
 * @param {(root: string) => void} run
 */
const withRepository = (overrides, run) => {
  const root = mkdtempSync(join(tmpdir(), "maia-documentation-drift-"));
  try {
    initializeFixtureRepository(root);
    writeFiles(root, consistentFiles(overrides));
    run(root);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

void test("accepts documents that state the counts the code holds", () => {
  withRepository([], (root) => {
    assert.deepEqual(checkDocumentationDrift({ root }), []);
  });
});

void test("names the file and both numbers when a README states 73 and the code has 78", () => {
  withRepository(desktopFiles({ methods: 78, states: "73" }), (root) => {
    assert.deepEqual(checkDocumentationDrift({ root }), [
      `${desktopReadmePath}: states 73 node_request operations, but ${desktopMethodsPath} has 78; update the document`,
    ]);
  });
});

void test("reads a count written as a word", () => {
  withRepository(
    [
      [
        desktopReadmePath,
        text([
          "- **Narrow native bridge.** Fifteen Tauri commands (`node_request`,",
          "  and the two [dictation](#dictation) commands).",
          "  `node_request` admits only the 2 operations, and this exact one-method",
          "  exemption.",
        ]),
      ],
    ],
    (root) => {
      assert.deepEqual(checkDocumentationDrift({ root }), [
        `${desktopReadmePath}: states 15 Tauri commands, but ${desktopHandlersPath} has 3; update the document`,
      ]);
    },
  );
});

void test("checks a count in a README that wraps its sentence across lines", () => {
  withRepository(
    [
      [
        interactionReadmePath,
        text([
          "The registries include all",
          "five methods.",
          "Registry metadata classifies all two methods as human-only.",
        ]),
      ],
    ],
    (root) => {
      assert.deepEqual(checkDocumentationDrift({ root }), [
        `${interactionReadmePath}: states 5 interaction request methods, but ${requestMethodsPath} has 2; update the document`,
      ]);
    },
  );
});

void test("fails when the statement of a count disappears", () => {
  withRepository([[presentationReadmePath, "No count here.\n"]], (root) => {
    assert.deepEqual(checkDocumentationDrift({ root }), [
      `${presentationReadmePath}: no statement of the presentation request methods count matches /All\\s+(\\w+)\\s+methods\\s+are\\s+human-only/u; update the claim table in scripts/quality/documentation/documentation-drift.mjs`,
    ]);
  });
});

void test("fails when a source holds nothing to count", () => {
  withRepository([[requestMethodsPath, "export {};\n"]], (root) => {
    const stale = `${interactionReadmePath}: states 2 interaction request methods, but ${requestMethodsPath} has 0; update the document`;
    assert.deepEqual(
      checkDocumentationDrift({ root }).filter((finding) =>
        finding.includes("interaction"),
      ),
      [stale, stale],
    );
  });
});

void test("fails when a source of truth cannot be read", () => {
  withRepository([], (root) => {
    rmSync(join(root, desktopMethodsPath));
    assert.deepEqual(checkDocumentationDrift({ root }), [
      `${desktopMethodsPath}: cannot be read to check the node_request operations count`,
      `${desktopMethodsPath}: cannot be read to check the native confirmation exemptions count`,
    ]);
  });
});

void test("the repository states the counts its code holds", () => {
  assert.deepEqual(checkDocumentationDrift(), []);
});

const architecturePath = "docs/contributing/architecture.mdx";
const fix = "scripts/quality/arch/architecture-manifest.mjs";

/** @param {string} packages @param {ReadonlyArray<string>} stages */
const architecturePage = (packages, stages) =>
  text([
    "## Processes and packages",
    "",
    `The two published package names stay: ${packages}. Per-platform`,
    "binaries ship as `@maiaos/bin-` packages.",
    "",
    "Where each check runs in CI:",
    "",
    ...stages,
    "",
    "So `check:architecture` adds no CI job.",
  ]);

const stagesListed = [
  "- static checks job: `lint-policy`,",
  "  `documentation-policy`",
  "- no CI job: `public-check`",
];

/** @type {FixtureFiles} */
const architectureFiles = [
  ["apps/cli/package.json", '{"name":"@maiaos/cli"}\n'],
  ["apps/web/package.json", '{"name":"@maiaos/web","private":true}\n'],
  ["services/node/package.json", '{"name":"@maiaos/node"}\n'],
  [
    architecturePath,
    architecturePage("`@maiaos/cli` and `@maiaos/node`", stagesListed),
  ],
];
const checks = [
  { ci: "static checks job", id: "lint-policy" },
  { ci: "static checks job", id: "documentation-policy" },
  { ci: "no CI job", id: "public-check" },
];

/**
 * The drift findings for the fixture, its page built from `packages` and
 * `stages`, with `overrides` written last.
 * @param {Readonly<{ checks?: ReadonlyArray<Readonly<{ ci: string; id: string }>>; overrides?: FixtureFiles; packages?: string; stages?: ReadonlyArray<string> }>} [options]
 */
const pageDrift = ({
  checks: listed = checks,
  overrides = [],
  packages = "`@maiaos/cli` and `@maiaos/node`",
  stages = stagesListed,
} = {}) => {
  const root = mkdtempSync(join(tmpdir(), "maia-architecture-drift-"));
  try {
    writeFiles(root, [
      ...architectureFiles,
      [architecturePath, architecturePage(packages, stages)],
      ...overrides,
    ]);
    return checkArchitecturePageDrift({ checks: listed, root });
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

void test("the architecture page passes when its lists match the packages and the manifest", () => {
  assert.deepEqual(pageDrift(), []);
});

void test("a manifest check the page omits, or a check it names that is gone, fails", () => {
  assert.deepEqual(
    pageDrift({
      checks: [
        ...checks.slice(0, 1),
        ...checks.slice(2),
        { ci: "no CI job", id: "growth" },
      ],
    }),
    [
      `${architecturePath}: names documentation-policy among the "static checks job" checks, but it is not in ${fix}; fix the page`,
      `${architecturePath}: does not name growth among the "no CI job" checks, which ${fix} has; add it to the page`,
    ],
  );
});

void test("a check listed under the wrong CI job fails", () => {
  assert.deepEqual(
    pageDrift({
      stages: [
        "- static checks job: `lint-policy`, `public-check`",
        "- no CI job: `documentation-policy`",
      ],
    }),
    [
      `${architecturePath}: names public-check among the "static checks job" checks, but it is not in ${fix}; fix the page`,
      `${architecturePath}: does not name documentation-policy among the "static checks job" checks, which ${fix} has; add it to the page`,
      `${architecturePath}: names documentation-policy among the "no CI job" checks, but it is not in ${fix}; fix the page`,
      `${architecturePath}: does not name public-check among the "no CI job" checks, which ${fix} has; add it to the page`,
    ],
  );
});

void test("a check named twice fails, under one CI job or two", () => {
  assert.deepEqual(
    pageDrift({
      stages: [
        ...stagesListed.slice(0, 2),
        "- no CI job: `public-check`, `lint-policy`",
      ],
    }),
    [
      `${architecturePath}: names lint-policy among the "no CI job" checks, but it is not in ${fix}; fix the page`,
    ],
  );
  assert.deepEqual(
    pageDrift({
      stages: [
        "- static checks job: `lint-policy`, `lint-policy`,",
        "  `documentation-policy`",
        "- no CI job: `public-check`",
      ],
    }),
    [
      `${architecturePath}: names lint-policy twice among the "static checks job" checks; keep one`,
    ],
  );
});

void test("a package named twice fails, even when the stated count matches", () => {
  assert.deepEqual(
    pageDrift({
      overrides: [
        [
          "services/node/package.json",
          '{"name":"@maiaos/node","private":true}\n',
        ],
      ],
      packages: "`@maiaos/cli` and `@maiaos/cli`",
    }),
    [
      `${architecturePath}: names @maiaos/cli twice among the published packages; keep one`,
    ],
  );
});

void test("prose after a bullet's ids and blank lines between bullets are not ids", () => {
  assert.deepEqual(
    pageDrift({
      stages: [
        "- static checks job: `lint-policy` and `documentation-policy`",
        "",
        "- no CI job: `public-check`, which runs on `main` for `scriptc`",
      ],
    }),
    [],
  );
});

void test("ids with digits and unscoped package names are read, and a bogus id fails", () => {
  assert.deepEqual(
    pageDrift({
      checks: [...checks, { ci: "no CI job", id: "p0-guard" }],
      overrides: [["packages/maia/package.json", '{"name":"maia"}\n']],
      packages: "`@maiaos/cli`, `@maiaos/node` and `maia`",
      stages: [
        ...stagesListed.slice(0, 2),
        "- no CI job: `public-check`, `p0-guard`, `bogus_check2`",
      ],
    }),
    [
      `${architecturePath}: says "two" published packages but names 3; update the page`,
      `${architecturePath}: names bogus_check2 among the "no CI job" checks, but it is not in ${fix}; fix the page`,
    ],
  );
});

void test("a package manifest that does not parse fails by name, not as page drift", () => {
  assert.deepEqual(pageDrift({ overrides: [["apps/cli/package.json", "{"]] }), [
    "apps/cli/package.json: cannot be parsed to check the published packages; fix its JSON",
  ]);
});

void test("ids before a period, an Oxford comma or parenthetical prose count", () => {
  assert.deepEqual(
    pageDrift({
      stages: [
        "- static checks job: `lint-policy`, and `documentation-policy`.",
        "- no CI job: `public-check` (runs on `main`)",
      ],
    }),
    [],
  );
});

void test("a CI job no check names fails, even with no ids", () => {
  assert.deepEqual(
    pageDrift({ stages: [...stagesListed, "- phantom job: none yet"] }),
    [
      `${architecturePath}: lists a CI job "phantom job" that no check's ci field in ${fix} names; fix the page`,
    ],
  );
});

void test("a page without its list of checks per CI stage fails", () => {
  const page = text([
    "The two published package names stay: `@maiaos/cli` and `@maiaos/node`.",
  ]);
  assert.deepEqual(pageDrift({ overrides: [[architecturePath, page]] }), [
    `${architecturePath}: no "Where each check runs in CI:" list; restore it or update scripts/quality/documentation/documentation-drift.mjs`,
  ]);
});

void test("the repository's architecture page names the published packages and the manifest's checks", () => {
  assert.deepEqual(checkArchitecturePageDrift({ checks: manifestChecks }), []);
});

void test("a published extensions package counts among the published packages", () => {
  assert.deepEqual(
    pageDrift({
      overrides: [
        ["extensions/package.json", '{"name":"@maiaos/extensions"}\n'],
      ],
    }),
    [
      `${architecturePath}: does not name @maiaos/extensions among the published packages, which the public workspace packages has; add it to the page`,
    ],
  );
  assert.deepEqual(
    pageDrift({
      overrides: [
        [
          "extensions/package.json",
          '{"name":"@maiaos/extensions","private":true}\n',
        ],
      ],
    }),
    [],
  );
});
