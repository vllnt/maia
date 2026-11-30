import console from "node:console";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";

import { parse } from "yaml";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";

/**
 * Writes `llms.txt` at the repository root: the index an AI tool reads first.
 * It comes from `docs/index.mdx`, `docs/nav.json` and each page's title and
 * description, in nav.json order, plus the repository files listed below and
 * the component rows of the README's repository map.
 * `--check` writes nothing and fails when the file differs from what the docs
 * give now. `--full <path>` writes that index followed by the text of every
 * docs page to the path the caller names; the repository commits no such
 * file, since it would change with every edit of a page.
 *
 * The form is the llms.txt convention: a title, a quoted summary, then
 * sections of `- [title](path): note` links. A path is relative to the
 * repository root. Neither text holds a draft page.
 */

const fix = "run node scripts/quality/llms-files.mjs and commit the result";
const indexFile = "llms.txt";

/** @typedef {readonly [title: string, path: string, note: string]} Link */

/**
 * The repository files the index links, each with its one line.
 * @type {ReadonlyArray<Link>}
 */
export const repositoryLinks = [
  [
    "README",
    "README.md",
    "status by area, a quick start and the repository map",
  ],
  [
    "Repository rules",
    "AGENTS.md",
    "the rules of every change, with the documentation and component maps",
  ],
  [
    "Architecture",
    "ARCHITECTURE.md",
    "a one-page map of the pieces, state ownership and folders",
  ],
  ["Roadmap", "ROADMAP.md", "what is planned, in which order"],
  ["Contributing", "CONTRIBUTING.md", "set up, checks and pull requests"],
  [
    "Code of conduct",
    "CODE_OF_CONDUCT.md",
    "expected behaviour and how to report",
  ],
  ["Support", "SUPPORT.md", "where to ask a question or report a bug"],
  ["Security", "SECURITY.md", "reporting and security guarantees"],
  ["Changelog", "CHANGELOG.md", "notable changes, by canary release"],
  ["License", "LICENSE", "the MIT License"],
];

const statusHeading = "## What works today";

/**
 * The paragraph under the status heading of the docs root page, which says
 * how far Maia is; empty when the page has none.
 * @param {string} body
 */
const readStatus = (body) =>
  new RegExp(`^${statusHeading}\\n\\n(.+)$`, "mu").exec(body)?.[1] ?? "";

/**
 * The component links: each row of the README's repository map that links a
 * component README, with the README's own words.
 * @param {string} root
 * @returns {ReadonlyArray<Link>}
 */
const readComponents = (root) =>
  Array.from(
    readFileSync(resolve(root, "README.md"), "utf8").matchAll(
      /^\| \[`(.+?)`\]\(\.\/(.+?\/README\.md)\) +\| (.+?) +\|$/gmu,
    ),
    ([, name = "", path = "", note = ""]) => [name, path, note],
  );

/** @typedef {Readonly<{ body: string; description: string; draft: boolean; path: string; title: string }>} Page */

/** @param {string} root @param {string} slug @returns {Page} */
const readPage = (root, slug) => {
  const path = `docs/${slug}.mdx`;
  const [, head = "", body = ""] =
    /^---\n(.*?)\n---\n(.*)$/su.exec(
      readFileSync(resolve(root, path), "utf8"),
    ) ?? [];
  const { description, draft, title } =
    /** @type {{ description?: unknown; draft?: unknown; title?: unknown }} */ (
      parse(head) ?? {}
    );
  return {
    body: body.trim(),
    description: typeof description === "string" ? description : "",
    draft: draft === true,
    path,
    title: typeof title === "string" ? title : slug,
  };
};

/** @param {string} root @returns {ReadonlyArray<readonly [title: string, pages: ReadonlyArray<Page>]>} */
const readSections = (root) => {
  /** @type {ReadonlyArray<{ pages: ReadonlyArray<string>; title: string }>} */
  const nav = JSON.parse(readFileSync(resolve(root, "docs/nav.json"), "utf8"));
  return nav.map(({ pages, title }) => [
    title,
    pages.map((slug) => readPage(root, slug)).filter(({ draft }) => !draft),
  ]);
};

/** @param {string} title @param {ReadonlyArray<Link>} links */
const section = (title, links) =>
  [
    `## ${title}`,
    "",
    ...links.map(([name, path, note]) => `- [${name}](${path}): ${note}`),
  ].join("\n");

/** @param {Page} page */
const fullText = ({ body, description, path, title }) =>
  [`# ${title}`, `Source: ${path}`, `> ${description}`, body].join("\n\n");

/**
 * The index, and the index followed by the text of every page.
 * @param {Readonly<{ root?: string }>} [options]
 * @returns {Readonly<{ full: string; index: string }>}
 */
export const renderLlmsFiles = ({ root = repositoryRoot } = {}) => {
  const home = readPage(root, "index");
  const sections = readSections(root);
  const [summary = ""] = home.body.split("\n\n");
  const index = [
    "# Maia OS",
    `> ${[summary.replaceAll("\n", " "), readStatus(home.body)].join(" ").trim()}`,
    section("Documentation", [[home.title, home.path, home.description]]),
    ...sections.map(([title, pages]) =>
      section(
        title,
        pages.map(({ description, path, title: name }) => [
          name,
          path,
          description,
        ]),
      ),
    ),
    section("Repository", repositoryLinks),
    section("Components", readComponents(root)),
  ].join("\n\n");
  const pages = [home, ...sections.flatMap(([, members]) => members)];
  return {
    full: `${[index, ...pages.map(fullText)].join("\n\n---\n\n")}\n`,
    index: `${index}\n`,
  };
};

/** @param {string} root */
const readIndex = (root) =>
  existsSync(resolve(root, indexFile))
    ? readFileSync(resolve(root, indexFile), "utf8")
    : "";

/**
 * A finding when the committed index differs from its sources, one when the
 * docs root page states no status, and one for each repository file the index
 * links and the tree lacks.
 * @param {Readonly<{ root?: string }>} [options]
 * @returns {ReadonlyArray<string>}
 */
export const checkLlmsFiles = ({ root = repositoryRoot } = {}) => [
  ...(readIndex(root) === renderLlmsFiles({ root }).index
    ? []
    : [
        `${indexFile}:1: [llms-files] differs from docs/nav.json, the pages' titles and descriptions and the README's repository map; ${fix}`,
      ]),
  ...(readStatus(readPage(root, "index").body) === ""
    ? [
        `docs/index.mdx:1: [llms-files] no paragraph under "${statusHeading}"; the index quotes it as Maia's status`,
      ]
    : []),
  ...[...repositoryLinks, ...readComponents(root)]
    .filter(([, path]) => !existsSync(resolve(root, path)))
    .map(
      ([, path]) =>
        `scripts/quality/llms-files.mjs:1: [llms-files] ${path} does not exist; fix its entry in repositoryLinks or its row in the README's repository map`,
    ),
];

if (isDirectRun(import.meta.url)) {
  const { values } = parseArgs({
    options: { check: { type: "boolean" }, full: { type: "string" } },
  });
  if (values.check === true) {
    const findings = checkLlmsFiles();
    findings.forEach((message) => {
      console.error(message);
    });
    if (findings.length > 0) process.exitCode = 1;
  } else if (values.full === undefined) {
    writeFileSync(resolve(repositoryRoot, indexFile), renderLlmsFiles().index);
  } else {
    writeFileSync(resolve(values.full), renderLlmsFiles().full);
  }
}
