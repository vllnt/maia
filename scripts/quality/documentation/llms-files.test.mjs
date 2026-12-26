import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import {
  checkLlmsFiles,
  renderLlmsFiles,
  repositoryLinks,
} from "./llms-files.mjs";

const install = "docs/getting-started/install.mdx";
const testing = "docs/contributing/testing.mdx";
const home =
  "Maia runs\nagents.\n\nMore.\n\n## What works today\n\nA **source candidate**.\n\n- More.";
const map = [
  "| Path | What it is |",
  "| ---- | ---------- |",
  "| [`apps/cli`](./apps/cli/README.md)     | `@maiaos/cli`: the command   |",
  "| [`services/node`](./services/node/README.md) | The Node |",
  "| [`plugins/maia`](./plugins/maia)       | A plugin, no README          |",
].join("\n");

/** @param {string} title @param {string} body @param {string} [keys] */
const page = (title, body, keys = "") =>
  `---\ntitle: ${title}\ndescription: About ${title}.\n${keys}---\n\n${body}\n`;

/** @param {ReadonlyArray<readonly [string, ReadonlyArray<string>]>} sections */
const nav = (sections) =>
  JSON.stringify(
    sections.map(([title, pages]) => ({ id: title, pages, title })),
  );

/** @param {string} root @param {string} path @param {string} content */
const put = (root, path, content) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
};

/** @param {string} root */
const generate = (root) => {
  put(root, "llms.txt", renderLlmsFiles({ root }).index);
};

/** A docs tree of three pages, one a draft, with a current index. @param {import("node:test").TestContext} context */
const createTree = (context) => {
  const root = mkdtempSync(join(tmpdir(), "llms-files-"));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  [...repositoryLinks.map(([, path]) => path), "apps/cli/README.md"].forEach(
    (path) => {
      put(root, path, "");
    },
  );
  put(root, "services/node/README.md", "");
  put(root, "README.md", map);
  put(root, "docs/index.mdx", page("Docs", home));
  put(root, install, page("Install", "## Steps\n\nRun it."));
  put(root, testing, page("Testing", "Test it."));
  put(root, "docs/contributing/soon.mdx", page("Soon", "x", "draft: true\n"));
  put(
    root,
    "docs/nav.json",
    nav([
      ["Getting started", ["getting-started/install"]],
      ["Contributing", ["contributing/testing", "contributing/soon"]],
    ]),
  );
  generate(root);
  return root;
};

const drift =
  "llms.txt:1: [llms-files] differs from docs/nav.json, the pages' titles and descriptions and the README's repository map; run node scripts/quality/documentation/llms-files.mjs and commit the result";

const indexStart = [
  "# Maia OS",
  "",
  "> Maia runs agents. A **source candidate**.",
  "",
  "## Documentation",
  "",
  "- [Docs](docs/index.mdx): About Docs.",
  "",
  "## Getting started",
  "",
  "- [Install](docs/getting-started/install.mdx): About Install.",
  "",
  "## Contributing",
  "",
  "- [Testing](docs/contributing/testing.mdx): About Testing.",
  "",
  "## Repository",
  "",
  "- [README](README.md): ",
].join("\n");

const indexEnd = [
  "- [License](LICENSE): the MIT License",
  "",
  "## Components",
  "",
  "- [apps/cli](apps/cli/README.md): `@maiaos/cli`: the command",
  "- [services/node](services/node/README.md): The Node\n",
].join("\n");

void test("the index is a title, a summary with the page's status, and link sections in nav.json order", (context) => {
  const text = renderLlmsFiles({ root: createTree(context) }).index;
  assert.ok(text.startsWith(indexStart), text);
  assert.ok(text.endsWith(indexEnd), text);
});

void test("the full text is the index, then each page's text in the same order", (context) => {
  const texts = renderLlmsFiles({ root: createTree(context) });
  const [index, ...pages] = texts.full.split("\n\n---\n\n");
  assert.equal(`${index ?? ""}\n`, texts.index);
  assert.deepEqual(pages, [
    `# Docs\n\nSource: docs/index.mdx\n\n> About Docs.\n\n${home}`,
    `# Install\n\nSource: ${install}\n\n> About Install.\n\n## Steps\n\nRun it.`,
    `# Testing\n\nSource: ${testing}\n\n> About Testing.\n\nTest it.\n`,
  ]);
});

void test("a changed page text passes, and a changed title fails until the index is regenerated", (context) => {
  const root = createTree(context);
  assert.deepEqual(checkLlmsFiles({ root }), []);
  put(root, install, page("Install", "## Steps\n\nRun it twice."));
  assert.deepEqual(checkLlmsFiles({ root }), []);
  put(root, install, page("Install Maia", "## Steps\n\nRun it twice."));
  assert.deepEqual(checkLlmsFiles({ root }), [drift]);
  generate(root);
  assert.deepEqual(checkLlmsFiles({ root }), []);
});

void test("a nav.json change, a missing index and a missing linked file each fail", (context) => {
  const root = createTree(context);
  put(root, "docs/nav.json", nav([["Contributing", ["contributing/testing"]]]));
  assert.deepEqual(checkLlmsFiles({ root }), [drift]);
  generate(root);
  rmSync(join(root, "llms.txt"));
  rmSync(join(root, ".github/SUPPORT.md"));
  assert.deepEqual(checkLlmsFiles({ root }), [
    drift,
    "scripts/quality/documentation/llms-files.mjs:1: [llms-files] .github/SUPPORT.md does not exist; fix its entry in repositoryLinks or its row in the README's repository map",
  ]);
});

void test("a changed README map row, a missing component README and a page without a status each fail", (context) => {
  const root = createTree(context);
  put(root, "README.md", map.replace("The Node", "Maia Node"));
  assert.deepEqual(checkLlmsFiles({ root }), [drift]);
  generate(root);
  rmSync(join(root, "apps/cli/README.md"));
  put(root, "docs/index.mdx", page("Docs", "Maia runs\nagents.\n\nMore."));
  generate(root);
  assert.deepEqual(checkLlmsFiles({ root }), [
    'docs/index.mdx:1: [llms-files] no paragraph under "## What works today"; the index quotes it as Maia\'s status',
    "scripts/quality/documentation/llms-files.mjs:1: [llms-files] apps/cli/README.md does not exist; fix its entry in repositoryLinks or its row in the README's repository map",
  ]);
});
