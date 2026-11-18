import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { initializeFixtureRepository } from "../lib/process.mjs";

import { checkDocumentationDrift } from "./documentation-drift.mjs";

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

void test("rejects a link to the old site roadmap and names the file and line", () => {
  const example = text([
    "# Example",
    "",
    "See the [roadmap](https://maia-os.vllnt.com/en/docs/roadmap#m0--measurement).",
    "Or the [bare one](https://maia-os.vllnt.com/docs/roadmap).",
    "Not this one: [decision](https://maia-os.vllnt.com/en/docs/decisions#d-001).",
    "Nor this one: [roadmap](../ROADMAP.md).",
  ]);
  withRepository([["docs/example.md", example]], (root) => {
    const finding =
      "link to the old site roadmap; link the repository ROADMAP.md with a relative path instead";
    assert.deepEqual(checkDocumentationDrift({ root }), [
      `docs/example.md:3: ${finding}`,
      `docs/example.md:4: ${finding}`,
    ]);
  });
});

void test("the repository states the counts its code holds and links its own roadmap", () => {
  assert.deepEqual(checkDocumentationDrift(), []);
});
