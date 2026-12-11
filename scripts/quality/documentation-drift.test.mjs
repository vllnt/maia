import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { initializeFixtureRepository } from "../lib/process.mjs";

import { checks } from "./architecture-manifest.mjs";
import {
  checkArchitecturePageDrift,
  checkDocumentationDrift,
} from "./documentation-drift.mjs";

const desktopReadmePath = "apps/desktop/README.md";
const desktopMethodsPath = "apps/desktop/src-tauri/src/node_methods.rs";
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
  "    node_bridge::node_request,",
  "    dictation_bridge::dictation_start,",
  "    dictation_bridge::dictation_finish",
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
      `${presentationReadmePath}: no statement of the presentation request methods count matches /All\\s+(\\w+)\\s+methods\\s+are\\s+human-only/u; update the claim table in scripts/quality/documentation-drift.mjs`,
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

/** @type {FixtureFiles} */
const architectureFiles = [
  ["apps/cli/package.json", '{"name":"@maiaos/cli"}\n'],
  ["apps/web/package.json", '{"name":"@maiaos/web","private":true}\n'],
  ["services/node/package.json", '{"name":"@maiaos/node"}\n'],
  [
    architecturePath,
    architecturePage("`@maiaos/cli` and `@maiaos/node`", [
      "- static checks job: `lint-policy`,",
      "  `documentation-policy`",
      "- no CI job: `public-check`, which a person runs with `pnpm public:check`",
    ]),
  ],
];
const checkIds = ["lint-policy", "documentation-policy", "public-check"];

/** @param {FixtureFiles} overrides @param {(root: string) => void} run */
const withArchitecturePage = (overrides, run) => {
  const root = mkdtempSync(join(tmpdir(), "maia-architecture-drift-"));
  try {
    writeFiles(root, [...architectureFiles, ...overrides]);
    run(root);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

void test("the architecture page passes when its lists match the packages and the manifest", () => {
  withArchitecturePage([], (root) => {
    assert.deepEqual(checkArchitecturePageDrift({ checkIds, root }), []);
  });
});

void test("a manifest check the page omits, or a check it names that is gone, fails", () => {
  withArchitecturePage([], (root) => {
    assert.deepEqual(
      checkArchitecturePageDrift({
        checkIds: ["lint-policy", "public-check", "growth"],
        root,
      }),
      [
        `${architecturePath}: names documentation-policy among the guardrail checks, but it is not in scripts/quality/architecture-manifest.mjs; remove it from the page`,
        `${architecturePath}: does not name growth, which is in scripts/quality/architecture-manifest.mjs; add it to the page`,
      ],
    );
  });
});

void test("a published package the page omits, or one it names that does not exist, fails", () => {
  withArchitecturePage(
    [
      ["packages/sdk/package.json", '{"name":"@maiaos/sdk"}\n'],
      [
        "services/node/package.json",
        '{"name":"@maiaos/node","private":true}\n',
      ],
    ],
    (root) => {
      assert.deepEqual(checkArchitecturePageDrift({ checkIds, root }), [
        `${architecturePath}: names @maiaos/node among the published packages, but it is not in the public workspace packages; remove it from the page`,
        `${architecturePath}: does not name @maiaos/sdk, which is in the public workspace packages; add it to the page`,
      ]);
    },
  );
});

void test("a page without its list of checks per CI stage fails", () => {
  withArchitecturePage(
    [[architecturePath, architecturePage("`@maiaos/cli`", [])]],
    (root) => {
      assert.deepEqual(checkArchitecturePageDrift({ checkIds, root }), [
        `${architecturePath}: no "Where each check runs in CI:" list; restore it or update scripts/quality/documentation-drift.mjs`,
      ]);
    },
  );
});

void test("a stated package count that differs from the names it lists fails", () => {
  withArchitecturePage(
    [
      [
        architecturePath,
        architecturePage("`@maiaos/cli`", [
          "- static checks job: `lint-policy`",
        ]),
      ],
    ],
    (root) => {
      assert.match(
        checkArchitecturePageDrift({ checkIds, root }).join("\n"),
        /says "two" published packages but names 1; update the page/u,
      );
    },
  );
});

void test("the repository's architecture page names the published packages and the manifest's checks", () => {
  assert.deepEqual(
    checkArchitecturePageDrift({ checkIds: checks.map(({ id }) => id) }),
    [],
  );
});
