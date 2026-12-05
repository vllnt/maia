import console from "node:console";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { posix, relative, resolve } from "node:path";
import process from "node:process";
import { URL } from "node:url";

import { parseDocument } from "yaml";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";
import { runRepositoryGit } from "../lib/process.mjs";
import {
  checkRoadmapLayout,
  ROADMAP_FILE,
  ROADMAP_FOLDER,
} from "../lib/roadmap.mjs";

import { checkLlmsFiles } from "./llms-files.mjs";

/**
 * Documentation contract (DOCS-1a, DOCS-1b): the rules the external docs site
 * relies on when it imports `docs/` at a release tag. A finding reads
 * `file:line: [rule] message`, and any finding exits 1.
 *
 * Layout: `docs/index.mdx`, `docs/nav.json`, pages at
 * `docs/<section>/<slug>.mdx` and images in `docs/assets/`. A slug is a page's
 * path without `.mdx`. `index` is the docs root: nav.json never lists it.
 *
 * Frontmatter: `title` and `description` (160 characters at most) are
 * required; `section`, `order` (a fallback, since nav.json decides), `since` (a
 * release tag) and `draft` are optional; any other key fails.
 *
 * Plain MDX: no import or export, and no `<` or `{` outside fenced blocks and
 * inline code (escape them as `\<` and `\{`). A link goes to a page's `.mdx`
 * file or a file in `docs/assets/` by relative path, or to another site over
 * https. A published page cannot link to a draft.
 *
 * Link a file outside `docs/` (a rule, a script, the roadmap) over https at
 * its place in the public repository, as
 * `https://github.com/vllnt/maia/blob/main/<path>`: the docs site imports
 * `docs/` alone, so a relative path out of it would not resolve there.
 *
 * nav.json is `[{ id, title, pages: [slug] }]`. Every slug needs a page, every
 * non-draft page needs a slug, and no id or slug repeats.
 *
 * Repository links: a Markdown or MDX link in any other file of the
 * repository that points into `docs/` must reach a file that exists, so
 * moving or renaming a page fails every link to it, naming the source file and
 * the target. The check reads the target file, never its anchor, and skips a
 * link to anything outside `docs/`.
 *
 * Generated index: `llms.txt` at the root must equal what `llms-files.mjs`
 * writes from nav.json and each page's title and description.
 *
 * Roadmap (ROADMAP-SPLIT): `ROADMAP.md` holds the introduction and the
 * contents list `pnpm roadmap --write` generates; each section is
 * `roadmap/<NNN>-<slug>/README.md` and each table row its own file,
 * `roadmap/<NNN>-<slug>/table-<k>/<PPPP>-<id>.md` (scripts/lib/roadmap.mjs).
 * A finding names the part and the fix. The parts are one document joined at
 * the root, so their relative links resolve from the root.
 *
 * `genericity.mjs` scans every tracked file, docs included, so this check owns
 * no denylist of deployment-specific or third-party names.
 */

const navFile = "docs/nav.json";
const indexFile = "docs/index.mdx";
const maximumDescription = 160;
const pagePattern =
  /^docs\/(?:index|[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9-]*)\.mdx$/u;
const inlineCode = /(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)/gu;
const repositoryFileUrl = "https://github.com/vllnt/maia/blob/main";

/** @param {unknown} value @returns {value is string} */
const isText = (value) => typeof value === "string" && value.trim() !== "";

/** @param {unknown} value @returns {value is Readonly<Record<string, unknown>>} */
const isRecord = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** @param {(value: unknown) => boolean} isValid */
const optional = (isValid) => (/** @type {unknown} */ value) =>
  value === undefined || isValid(value);

/** @type {Readonly<Record<string, readonly [(value: unknown) => boolean, string]>>} */
const frontmatterKeys = {
  description: [
    (value) => isText(value) && value.length <= maximumDescription,
    `a non-empty string of at most ${String(maximumDescription)} characters`,
  ],
  draft: [optional((value) => typeof value === "boolean"), "true or false"],
  order: [optional(Number.isInteger), "an integer"],
  section: [optional(isText), "a non-empty string"],
  since: [
    optional(
      (value) =>
        typeof value === "string" &&
        /^v\d+\.\d+\.\d+(?:-[\w.]+)?$/u.test(value),
    ),
    "a release tag such as v0.1.0-canary.64",
  ],
  title: [isText, "a non-empty string"],
};

/** @type {ReadonlyArray<readonly [string, RegExp, string]>} */
const bodyRules = [
  [
    "no-esm",
    /^(?:import|export) /u,
    "no import or export: the component allow-list has not shipped",
  ],
  [
    "no-html",
    /(?<!\\)</u,
    String.raw`no raw HTML, JSX or comments: write Markdown, put it in code, or escape it as \<`,
  ],
  [
    "no-expression",
    /(?<!\\)\{/u,
    String.raw`no JSX expression: put it in code or escape it as \{`,
  ],
];

/**
 * @typedef {Readonly<{
 *   draft: boolean;
 *   file: string;
 *   findings: ReadonlyArray<string>;
 *   lines: ReadonlyArray<string>;
 * }>} Page
 */

/** @typedef {Readonly<{ drafts: ReadonlySet<string>; files: ReadonlySet<string>; page: Page; pages: ReadonlySet<string> }>} LinkContext */

/** @param {string} file @param {number} line */
const place = (file, line) => `${file}:${String(line)}`;

/** @param {string} where @param {string} rule @param {string} message */
const finding = (where, rule, message) => `${where}: [${rule}] ${message}`;

const noFrontmatter =
  "start the page with a --- block of YAML keys and close it with ---";

/** The place of a key's line in the frontmatter, or of the first line. @param {string} file @param {ReadonlyArray<string>} head */
const keyPlace = (file, head) => (/** @type {string} */ key) =>
  place(file, head.findIndex((line) => line.startsWith(`${key}:`)) + 1 || 1);

/**
 * @param {Readonly<Record<string, unknown>>} data
 * @param {(key: string) => string} where
 */
const frontmatterFindings = (data, where) => [
  ...Object.keys(data)
    .filter((key) => !Object.hasOwn(frontmatterKeys, key))
    .map((key) =>
      finding(
        where(key),
        "frontmatter-key",
        `unknown key ${key}; the keys are ${Object.keys(frontmatterKeys).join(", ")}`,
      ),
    ),
  ...Object.entries(frontmatterKeys)
    .filter(([key, [isValid]]) => !isValid(data[key]))
    .map(([key, [, expected]]) =>
      finding(where(key), `frontmatter-${key}`, `${key} must be ${expected}`),
    ),
];

/**
 * Lines count from 1; the body starts after the closing fence.
 * @param {string} file @param {ReadonlyArray<string>} lines
 * @returns {Readonly<{ bodyStart: number; draft: boolean; findings: ReadonlyArray<string> }>}
 */
const readFrontmatter = (file, lines) => {
  const end = lines[0] === "---" ? lines.indexOf("---", 1) : -1;
  /** @param {number} line @param {string} message */
  const invalid = (line, message) => ({
    bodyStart: end + 1,
    draft: false,
    findings: [finding(place(file, line), "frontmatter", message)],
  });
  if (end === -1) return invalid(1, noFrontmatter);
  const document = parseDocument(lines.slice(1, end).join("\n"), {
    uniqueKeys: true,
  });
  const [error] = document.errors;
  if (error !== undefined) {
    const line = 1 + (error.linePos?.[0].line ?? 1);
    return invalid(line, `invalid YAML: ${error.message.split("\n")[0] ?? ""}`);
  }
  /** @type {unknown} */
  const data = document.toJS() ?? {};
  if (!isRecord(data)) {
    return invalid(1, "the frontmatter must be a mapping of keys to values");
  }
  return {
    bodyStart: end + 1,
    draft: data.draft === true,
    findings: frontmatterFindings(data, keyPlace(file, lines.slice(0, end))),
  };
};

/**
 * Blanks the frontmatter, fenced blocks and inline code, keeping line numbers.
 * @param {ReadonlyArray<string>} lines @param {number} bodyStart
 */
const blankCode = (lines, bodyStart) => {
  let fence = "";
  return lines.map((line, index) => {
    if (index < bodyStart) return "";
    const [, ticks = "", info = ""] =
      /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(line) ?? [];
    if (fence === "") {
      if (ticks === "") return line.replaceAll(inlineCode, "");
      fence = ticks;
    } else if (
      ticks.startsWith(fence.slice(0, 1)) &&
      ticks.length >= fence.length &&
      info.trim() === ""
    ) {
      fence = "";
    }
    return "";
  });
};

/** @param {string} root @param {string} file @returns {Page} */
const readPage = (root, file) => {
  const lines = readFileSync(resolve(root, file), "utf8").split(/\r?\n/u);
  const { bodyStart, draft, findings } = readFrontmatter(file, lines);
  return { draft, file, findings, lines: blankCode(lines, bodyStart) };
};

/** @param {string} line */
const linkTargets = (line) => [
  ...Array.from(
    line.matchAll(/\]\(\s*([^)\s]*)/gu),
    ([, target = ""]) => target,
  ),
  ...(/^ {0,3}\[[^\]]+\]:\s*(\S+)/u.exec(line)?.slice(1) ?? []),
];

/**
 * @param {string} target @param {LinkContext} context
 * @returns {readonly [string, string] | undefined}
 */
const linkProblem = (target, { drafts, files, page, pages }) => {
  if (target.startsWith("#")) return;
  if (/^(?:[A-Za-z][A-Za-z\d+.-]*:|\/)/u.test(target)) {
    return URL.canParse(target) && new URL(target).protocol === "https:"
      ? undefined
      : [
          "link-absolute",
          "only an https link to another site is allowed, and no root-relative path",
        ];
  }
  const [path = ""] = target.split(/[#?]/u);
  const resolved = posix.join(posix.dirname(page.file), path);
  if (drafts.has(resolved) && !page.draft) {
    return ["link-draft", "a published page cannot link to a draft page"];
  }
  return pages.has(resolved) ||
    (resolved.startsWith("docs/assets/") && files.has(resolved))
    ? undefined
    : [
        "link-broken",
        `${path} (${resolved}) is not a page's .mdx file or a file in docs/assets/${
          resolved.startsWith("docs/")
            ? ""
            : `; link a repository file as ${repositoryFileUrl}/<path>`
        }`,
      ];
};

/** @param {Page} page @param {LinkContext} context */
const bodyFindings = (page, context) =>
  page.lines.flatMap((line, index) => {
    const where = place(page.file, index + 1);
    return [
      ...bodyRules.flatMap(([rule, pattern, message]) =>
        pattern.test(line) ? [finding(where, rule, message)] : [],
      ),
      ...linkTargets(line).flatMap((target) => {
        const problem = linkProblem(target, context);
        return problem === undefined
          ? []
          : [finding(where, problem[0], problem[1])];
      }),
    ];
  });

/**
 * @typedef {Readonly<{ id: string; pages: ReadonlyArray<string>; title: string }>} Section
 */

/** @param {unknown} section @returns {section is Section} */
const isSection = (section) =>
  isRecord(section) &&
  isText(section.id) &&
  isText(section.title) &&
  Array.isArray(section.pages) &&
  section.pages.every((slug) => typeof slug === "string");

/**
 * @param {string} text
 * @returns {Readonly<{ sections: ReadonlyArray<Section> } | { problem: string }>}
 */
const parseNav = (text) => {
  /** @type {unknown} */
  let nav;
  try {
    nav = JSON.parse(text);
  } catch (error) {
    const reason = error instanceof Error ? error.message : "unreadable";
    return { problem: `invalid JSON: ${reason}` };
  }
  return Array.isArray(nav) && nav.every((section) => isSection(section))
    ? { sections: nav }
    : {
        problem:
          'nav.json must be an array of { "id", "title", "pages": [slug] } sections',
      };
};

/** @param {ReadonlyArray<string>} values */
const repeated = (values) => [
  ...new Set(values.filter((value, index) => values.indexOf(value) !== index)),
];

/**
 * @param {ReadonlyArray<string>} listed
 * @param {ReadonlyMap<string, Page>} sectionPages
 * @param {(value: string) => string} where
 */
const pageFindings = (listed, sectionPages, where) => [
  ...[...new Set(listed)]
    .filter((slug) => !sectionPages.has(slug))
    .map((slug) =>
      finding(
        where(slug),
        "nav-missing-page",
        `no page docs/${slug}.mdx; add it or remove the entry (index is the docs root and never appears in nav)`,
      ),
    ),
  ...[...sectionPages]
    .filter(([slug, { draft }]) => !draft && !listed.includes(slug))
    .map(([slug, { file }]) =>
      finding(
        place(file, 1),
        "nav-unlisted-page",
        `add ${slug} to a section of docs/nav.json, or set draft: true`,
      ),
    ),
];

/**
 * @param {string} root @param {ReadonlyMap<string, Page>} sectionPages
 */
const navFindings = (root, sectionPages) => {
  const path = resolve(root, navFile);
  /** @param {string} message */
  const shape = (message) => [finding(place(navFile, 1), "nav-shape", message)];
  if (!existsSync(path)) return shape("docs/nav.json is missing");
  const text = readFileSync(path, "utf8");
  const parsed = parseNav(text);
  if ("problem" in parsed) return shape(parsed.problem);
  const lines = text.split("\n");
  const where = (/** @type {string} */ value) =>
    place(
      navFile,
      lines.findIndex((line) => line.includes(`"${value}"`)) + 1 || 1,
    );
  const listed = parsed.sections.flatMap(({ pages }) => pages);
  return [
    ...[
      ...repeated(parsed.sections.map(({ id }) => id)),
      ...repeated(listed),
    ].map((value) =>
      finding(where(value), "nav-duplicate", `${value} appears more than once`),
    ),
    ...pageFindings(listed, sectionPages, where),
  ];
};

/** @param {ReadonlyArray<string>} files */
const layoutFindings = (files) => [
  ...files
    .filter(
      (file) =>
        !pagePattern.test(file) &&
        file !== navFile &&
        !file.startsWith("docs/assets/"),
    )
    .map((file) =>
      finding(
        place(file, 1),
        "layout",
        "unexpected file: pages are docs/index.mdx or docs/<section>/<slug>.mdx, images live in docs/assets/",
      ),
    ),
  ...(files.includes(indexFile)
    ? []
    : [
        finding(place(indexFile, 1), "layout", "the docs root page is missing"),
      ]),
];

/** @param {string} root */
const listDocumentationFiles = (root) => {
  const directory = resolve(root, "docs");
  return existsSync(directory)
    ? readdirSync(directory, { recursive: true, withFileTypes: true })
        .filter((entry) => !entry.isDirectory())
        .map((entry) => relative(root, resolve(entry.parentPath, entry.name)))
        .sort()
    : [];
};

/**
 * The section pages by slug: every page but the docs root.
 * @param {ReadonlyArray<Page>} pages @returns {ReadonlyMap<string, Page>}
 */
const bySlug = (pages) =>
  new Map(
    pages
      .filter(({ file }) => file !== indexFile)
      .map((page) => [page.file.slice("docs/".length, -".mdx".length), page]),
  );

/**
 * @param {Readonly<{ root?: string }>} [options]
 * @returns {ReadonlyArray<string>}
 */
export const checkDocumentationContract = ({ root = repositoryRoot } = {}) => {
  const files = listDocumentationFiles(root);
  const pageFiles = files.filter((file) => pagePattern.test(file));
  const pages = pageFiles.map((file) => readPage(root, file));
  const context = {
    drafts: new Set(pages.filter(({ draft }) => draft).map(({ file }) => file)),
    files: new Set(files),
    pages: new Set(pageFiles),
  };
  return [
    ...layoutFindings(files),
    ...pages.flatMap((page) => [
      ...page.findings,
      ...bodyFindings(page, { ...context, page }),
    ]),
    ...navFindings(root, bySlug(pages)),
  ];
};

/**
 * Markdown and MDX files of the repository, tracked or new and not ignored,
 * but not the docs pages, which `checkDocumentationContract` covers.
 * @param {string} root
 */
const listMarkdownFiles = (root) => {
  const run = runRepositoryGit({
    arguments: [
      "ls-files",
      "--cached",
      "--others",
      "--exclude-standard",
      "-z",
      "--",
      "*.md",
      "*.mdx",
    ],
    cwd: root,
  });
  if (run.status !== 0) throw new Error(`git ls-files failed: ${run.stderr}`);
  return run.stdout
    .split("\0")
    .filter(
      (file) =>
        file !== "" &&
        !pagePattern.test(file) &&
        existsSync(resolve(root, file)),
    );
};

/**
 * A link target under `docs/`, resolved from the root, or none for a link that
 * stays on another site, in the same file or outside `docs/`.
 * @param {string} file @param {string} target
 */
const documentationPathOf = (file, target) => {
  if (target.startsWith("#") || /^[A-Za-z][A-Za-z\d+.-]*:/u.test(target))
    return;
  const [path = ""] = target.split(/[#?]/u);
  const from = file.startsWith(`${ROADMAP_FOLDER}/`) ? ROADMAP_FILE : file;
  const resolved = path.startsWith("/")
    ? path.slice(1)
    : posix.join(posix.dirname(from), path);
  return resolved.startsWith("docs/") ? resolved : undefined;
};

/**
 * @param {Readonly<{ root?: string }>} [options]
 * @returns {ReadonlyArray<string>}
 */
export const checkRepositoryLinks = ({ root = repositoryRoot } = {}) =>
  listMarkdownFiles(root).flatMap((file) =>
    blankCode(
      readFileSync(resolve(root, file), "utf8").split(/\r?\n/u),
      0,
    ).flatMap((line, index) =>
      linkTargets(line).flatMap((target) => {
        const documentationPath = documentationPathOf(file, target);
        return documentationPath === undefined ||
          existsSync(resolve(root, documentationPath))
          ? []
          : [
              finding(
                place(file, index + 1),
                "docs-link",
                `${target} (${documentationPath}) does not exist; a docs page is docs/<section>/<slug>.mdx`,
              ),
            ];
      }),
    ),
  );

if (isDirectRun(import.meta.url)) {
  const findings = [
    ...checkDocumentationContract(),
    ...checkRepositoryLinks(),
    ...checkLlmsFiles(),
    ...checkRoadmapLayout(repositoryRoot),
  ];
  findings.forEach((message) => {
    console.error(message);
  });
  if (findings.length > 0) process.exitCode = 1;
}
