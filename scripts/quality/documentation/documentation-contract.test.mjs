import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { initializeFixtureRepository } from "../../lib/process.mjs";

import {
  checkDocumentationContract,
  checkRepositoryLinks,
} from "./documentation-contract.mjs";

/** File changes: a path and its new text, or `undefined` to remove the file. */
/** @typedef {ReadonlyArray<readonly [string, string | undefined]>} Changes */

const index = "docs/index.mdx";
const install = "docs/getting-started/install.mdx";
const navPath = "docs/nav.json";
const frontmatter = "title: Page\ndescription: A short description.\n";

/** A page whose first body line is line 6. @param {string} body @param {string} [keys] */
const page = (body, keys = frontmatter) => `---\n${keys}---\n\n${body}\n`;

/** @param {...string} slugs */
const nav = (...slugs) =>
  JSON.stringify(
    [{ id: "getting-started", pages: slugs, title: "Getting started" }],
    undefined,
    2,
  );

/** @param {string} path @param {string} content @returns {Changes} */
const only = (path, content) => [[path, content]];

/** @param {string} path @returns {Changes} */
const without = (path) => [[path, undefined]];

/** @param {number} length */
const describedBy = (length) =>
  `title: Page\ndescription: ${"a".repeat(length)}\n`;

const allowedBody = [
  "Back to [home](../index.mdx#top), ![logo](../assets/logo.svg) and [out](https://example.com/a?b=1).",
  "A repository file: [contributing](https://github.com/vllnt/maia/blob/main/CONTRIBUTING.md).",
  "Jump [below](#below).",
  "",
  "[reference]: ../index.mdx",
  "",
  "Escaped \\< and \\{ are literal; `<div>` and `{x}` are code.",
  "",
  "```js",
  'import x from "y";',
  "export const z = <script>{x}</script>;",
  "```",
].join("\n");

/** The passing tree, one entry per file under the repository root. @type {Changes} */
const validTree = [
  ["docs/assets/logo.svg", "<svg></svg>"],
  [
    install,
    page(
      allowedBody,
      `${frontmatter}section: getting-started\norder: 1\nsince: v0.1.0-canary.64\n`,
    ),
  ],
  [
    // A draft may link to a published page and to a draft.
    "docs/getting-started/soon.mdx",
    page(
      "Back to [install](./install.mdx) and [here](./soon.mdx).",
      `${frontmatter}draft: true\n`,
    ),
  ],
  [index, page("Start with [install](./getting-started/install.mdx).")],
  [navPath, nav("getting-started/install")],
];

/** @param {Changes} changes @param {(root: string) => ReadonlyArray<string>} run */
const inTree = (changes, run) => {
  const root = mkdtempSync(join(tmpdir(), "documentation-contract-"));
  try {
    new Map([...validTree, ...changes]).forEach((content, path) => {
      if (content === undefined) return;
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), content);
    });
    return run(root);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

/** @param {Changes} [changes] */
const check = (changes = []) =>
  inTree(changes, (root) => checkDocumentationContract({ root }));

/** The repository link check lists files through Git. @param {Changes} [changes] */
const checkLinks = (changes = []) =>
  inTree(changes, (root) => {
    initializeFixtureRepository(root);
    return checkRepositoryLinks({ root });
  });

void test("a tree that follows the contract has no finding", () => {
  assert.deepEqual(check(), []);
});

void test("a description of 160 characters passes", () => {
  assert.deepEqual(check(only(index, page("Text.", describedBy(160)))), []);
});

void test("a link out of docs names the https form of a repository file", () => {
  const [message] = check(only(index, page("[a](../README.md)")));
  assert.ok(
    message?.endsWith(
      "link a repository file as https://github.com/vllnt/maia/blob/main/<path>",
    ),
    message,
  );
});

/** A case name, the file changes, and the one finding they cause. @type {ReadonlyArray<readonly [string, Changes, string]>} */
const failures = [
  [
    "import",
    only(index, page('import Card from "./card"')),
    `${index}:6: [no-esm]`,
  ],
  ["export", only(index, page("export const x = 1")), `${index}:6: [no-esm]`],
  [
    "raw HTML",
    only(index, page("Some <b>bold</b> text.")),
    `${index}:6: [no-html]`,
  ],
  [
    "script",
    only(index, page("<script>alert(1)</script>")),
    `${index}:6: [no-html]`,
  ],
  ["HTML comment", only(index, page("<!-- note -->")), `${index}:6: [no-html]`],
  [
    "JSX expression",
    only(index, page("Total: {1 + 1}")),
    `${index}:6: [no-expression]`,
  ],
  [
    "http link",
    only(index, page("[a](http://example.com)")),
    `${index}:6: [link-absolute]`,
  ],
  [
    "root-relative link",
    only(index, page("[a](/docs/x)")),
    `${index}:6: [link-absolute]`,
  ],
  [
    "absolute link in a reference definition",
    only(index, page("[a]: http://example.com/x")),
    `${index}:6: [link-absolute]`,
  ],
  [
    "broken relative link",
    only(index, page("[a](./missing.mdx)")),
    `${index}:6: [link-broken]`,
  ],
  [
    "broken image",
    only(index, page("![a](./assets/missing.png)")),
    `${index}:6: [link-broken]`,
  ],
  [
    "link out of docs",
    only(index, page("[a](../README.md)")),
    `${index}:6: [link-broken]`,
  ],
  [
    "link to a page's .md path",
    only(index, page("[a](./getting-started/install.md)")),
    `${index}:6: [link-broken]`,
  ],
  [
    "published page linking to a draft",
    only(index, page("[a](./getting-started/soon.mdx)")),
    `${index}:6: [link-draft]`,
  ],
  [
    "missing frontmatter",
    only(index, "Just text.\n"),
    `${index}:1: [frontmatter]`,
  ],
  [
    "missing title",
    only(index, page("Text.", "description: A short description.\n")),
    `${index}:1: [frontmatter-title]`,
  ],
  [
    "missing description",
    only(index, page("Text.", "title: Page\n")),
    `${index}:1: [frontmatter-description]`,
  ],
  [
    "161-character description",
    only(index, page("Text.", describedBy(161))),
    `${index}:3: [frontmatter-description]`,
  ],
  [
    "unknown frontmatter key",
    only(index, page("Text.", `${frontmatter}color: red\n`)),
    `${index}:4: [frontmatter-key]`,
  ],
  [
    "since that is not a release tag",
    only(index, page("Text.", `${frontmatter}since: 1.0\n`)),
    `${index}:4: [frontmatter-since]`,
  ],
  [
    "draft that is not a boolean",
    only(index, page("Text.", `${frontmatter}draft: later\n`)),
    `${index}:4: [frontmatter-draft]`,
  ],
  [
    "nav slug without a page",
    only(navPath, nav("getting-started/install", "getting-started/ghost")),
    `${navPath}:6: [nav-missing-page]`,
  ],
  [
    "index listed in nav",
    only(navPath, nav("getting-started/install", "index")),
    `${navPath}:6: [nav-missing-page]`,
  ],
  [
    "page missing from nav",
    only(navPath, nav()),
    `${install}:1: [nav-unlisted-page]`,
  ],
  [
    "duplicate nav slug",
    only(navPath, nav("getting-started/install", "getting-started/install")),
    `${navPath}:5: [nav-duplicate]`,
  ],
  [
    "nav that is not a list of sections",
    only(navPath, '{ "sections": [] }'),
    `${navPath}:1: [nav-shape]`,
  ],
  ["nav that is not JSON", only(navPath, "["), `${navPath}:1: [nav-shape]`],
  ["missing nav", without(navPath), `${navPath}:1: [nav-shape]`],
  [
    "missing index",
    // The install page no longer links to the index it removes.
    [
      [index, undefined],
      [install, page("Text.")],
    ],
    `${index}:1: [layout]`,
  ],
  [
    "a Markdown page",
    only("docs/notes.md", "# Notes\n"),
    "docs/notes.md:1: [layout]",
  ],
  [
    "a contributor page that did not move",
    only("docs/development.md", "# Development\n"),
    "docs/development.md:1: [layout]",
  ],
  [
    "a page nested deeper than a section",
    only("docs/a/b/c.mdx", page("Text.")),
    "docs/a/b/c.mdx:1: [layout]",
  ],
];

failures.forEach(([name, changes, expected]) => {
  void test(`fails on ${name}`, () => {
    const findings = check(changes);
    assert.equal(findings.length, 1, findings.join("\n"));
    assert.ok(findings[0]?.startsWith(`${expected} `), findings[0]);
  });
});

void test("links to docs files that exist, other sites and other files pass", () => {
  const links = [
    "[a](./docs/getting-started/install.mdx#top) [b](./docs/index.mdx)",
    "[c](./docs/assets/logo.svg) [d](./docs/) [e](/docs/index.mdx)",
    "[f](https://example.com/docs/old.md) [g](#top) [h](./CONTRIBUTING.md)",
    "[i](mailto:team@example.com)",
    "",
    "[j]: ./docs/index.mdx",
  ].join("\n");
  assert.deepEqual(
    checkLinks([
      ["AGENTS.md", links],
      ["packages/a/README.md", "[a](../../docs/index.mdx)\n"],
    ]),
    [],
  );
});

void test("links in code and in docs pages are not checked as repository links", () => {
  const code = ["`[a](./docs/old.md)`", "```md", "[b](./docs/old.md)", "```"];
  assert.deepEqual(
    checkLinks([
      ["README.md", code.join("\n")],
      // The contract check owns this broken link.
      [index, page("[a](./missing.mdx)")],
    ]),
    [],
  );
});

/** A case name, the file changes, and the one finding they cause. @type {ReadonlyArray<readonly [string, Changes, string]>} */
const linkFailures = [
  [
    "a link to a page's old path",
    only("AGENTS.md", "Read\n\n[effect](./docs/effect.md#baseline)\n"),
    "AGENTS.md:3: [docs-link] ./docs/effect.md#baseline (docs/effect.md)",
  ],
  [
    "a link from a nested README",
    only("packages/a/README.md", "[a](../../docs/old.md)\n"),
    "packages/a/README.md:1: [docs-link] ../../docs/old.md (docs/old.md)",
  ],
  [
    "a root-relative link",
    only("README.md", "[a](/docs/old.md)\n"),
    "README.md:1: [docs-link] /docs/old.md (docs/old.md)",
  ],
  [
    "a reference definition",
    only("README.md", "[a]: ./docs/old.md\n"),
    "README.md:1: [docs-link] ./docs/old.md (docs/old.md)",
  ],
  [
    "a missing asset",
    only("README.md", "![a](./docs/assets/missing.png)\n"),
    "README.md:1: [docs-link] ./docs/assets/missing.png (docs/assets/missing.png)",
  ],
];

linkFailures.forEach(([name, changes, expected]) => {
  void test(`fails on ${name}`, () => {
    const findings = checkLinks(changes);
    assert.equal(findings.length, 1, findings.join("\n"));
    assert.ok(findings[0]?.startsWith(`${expected} `), findings[0]);
  });
});
