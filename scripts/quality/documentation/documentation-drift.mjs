import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { repositoryRoot } from "../../dev/environment.mjs";
import {
  parseDesktopConfirmationExemptions,
  parseDesktopReviewedMethods,
  parseProtocolMethods,
} from "../registry/registry-parity.mjs";

const desktopReadme = "apps/desktop/README.md";
const tauriHandlers = "apps/desktop/src-tauri/src/lib.rs";
const desktopMethods = "apps/desktop/src-tauri/src/node/node_methods.rs";
const requestMethods = "packages/protocol/src/local-node/node-api/methods.ts";
const numberWords =
  "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty".split(
    " ",
  );

/**
 * @typedef {Readonly<{
 *   count: (source: string) => number;
 *   document: string;
 *   pattern: RegExp;
 *   source: string;
 *   subject: string;
 * }>} CountClaim
 */

/** @param {string} source @returns {ReadonlyArray<string>} */
const parseTauriCommands = (source) => {
  const block = /generate_handler!\[([\s\S]*?)\]/u.exec(source);
  return [
    ...(block?.[1] ?? "")
      .replaceAll(/\/\/[^\n]*/gu, "")
      .matchAll(/\b[a-z_]+(?:::[a-z_]+)+\b/gu),
  ].map(([command]) => command);
};

/** @param {string} source */
const countConfirmationExemptions = (source) => {
  const exemptions = parseDesktopConfirmationExemptions(source);
  return exemptions === false ? 0 : exemptions.length;
};

/** @param {string} prefix @returns {(source: string) => number} */
const requestMethodsStartingWith = (prefix) => (source) =>
  parseProtocolMethods(source).filter((method) => method.startsWith(prefix))
    .length;

/**
 * Each count a document states about a list the code owns: the pattern's first
 * group is the stated number (digits or a word up to twenty) and `count` reads
 * the real one from `source`. Rewording a statement means updating its pattern.
 * @type {ReadonlyArray<CountClaim>}
 */
const countClaims = [
  {
    count: (source) => parseTauriCommands(source).length,
    document: desktopReadme,
    pattern: /bridge\.\*\*\s+(\w+)\s+Tauri\s+commands/u,
    source: tauriHandlers,
    subject: "Tauri commands",
  },
  {
    count: (source) =>
      parseTauriCommands(source).filter((command) =>
        command.startsWith("voice::dictation_bridge::"),
      ).length,
    document: desktopReadme,
    pattern: /the\s+(\w+)\s+\[dictation\]\(#dictation\)\s+commands/u,
    source: tauriHandlers,
    subject: "dictation commands",
  },
  {
    count: (source) => parseDesktopReviewedMethods(source).length,
    document: desktopReadme,
    pattern: /admits\s+only\s+the\s+(\d+)\s+operations/u,
    source: desktopMethods,
    subject: "node_request operations",
  },
  {
    count: countConfirmationExemptions,
    document: desktopReadme,
    pattern: /this\s+exact\s+(\w+)-method\s+exemption/u,
    source: desktopMethods,
    subject: "native confirmation exemptions",
  },
  {
    count: requestMethodsStartingWith("interaction."),
    document: "packages/protocol/src/interaction/README.md",
    pattern: /include\s+all\s+(\w+)\s+methods/u,
    source: requestMethods,
    subject: "interaction request methods",
  },
  {
    count: requestMethodsStartingWith("interaction."),
    document: "packages/protocol/src/interaction/README.md",
    pattern: /classifies\s+all\s+(\w+)\s+methods/u,
    source: requestMethods,
    subject: "interaction request methods",
  },
  {
    count: requestMethodsStartingWith("presentation."),
    document: "packages/protocol/src/presentation/README.md",
    pattern: /All\s+(\w+)\s+methods\s+are\s+human-only/u,
    source: requestMethods,
    subject: "presentation request methods",
  },
];

/** @param {string} root @param {string} path */
const readText = (root, path) => {
  try {
    return readFileSync(resolve(root, path), "utf8");
  } catch {
    return false;
  }
};

/** @param {string} text */
const statedNumber = (text) =>
  /^\d+$/u.test(text) ? Number(text) : numberWords.indexOf(text.toLowerCase());

/** @param {string} root @param {CountClaim} claim */
const checkCountClaim = (
  root,
  { count, document, pattern, source, subject },
) => {
  const text = readText(root, document);
  const code = readText(root, source);
  if (text === false || code === false) {
    return [
      `${text === false ? document : source}: cannot be read to check the ${subject} count`,
    ];
  }
  const stated = pattern.exec(text)?.[1];
  if (stated === undefined) {
    return [
      `${document}: no statement of the ${subject} count matches ${String(pattern)}; update the claim table in scripts/quality/documentation/documentation-drift.mjs`,
    ];
  }
  const actual = count(code);
  const number = statedNumber(stated);
  return number === actual
    ? []
    : [
        `${document}: states ${number < 0 ? `"${stated}"` : String(number)} ${subject}, but ${source} has ${String(actual)}; update the document`,
      ];
};

/**
 * Findings for a stated count that differs from the code.
 * @param {Readonly<{ root?: string }>} [options]
 * @returns {ReadonlyArray<string>}
 */
export const checkDocumentationDrift = ({ root = repositoryRoot } = {}) => [
  ...countClaims.flatMap((claim) => checkCountClaim(root, claim)),
];

const architecturePage = "docs/contributing/architecture.mdx";
const workspaceContainers = ["apps", "packages", "services"];

/**
 * Each workspace package manifest and its parsed content, undefined when it
 * does not parse: each container's packages, and the `extensions` package.
 * @param {string} root
 * @returns {ReadonlyArray<readonly [string, { name?: unknown; private?: unknown } | undefined]>}
 */
const packageManifests = (root) =>
  [
    ...workspaceContainers.flatMap((container) =>
      existsSync(resolve(root, container))
        ? readdirSync(resolve(root, container)).map(
            (name) => `${container}/${name}/package.json`,
          )
        : [],
    ),
    "extensions/package.json",
  ]
    .filter((path) => existsSync(resolve(root, path)))
    .map((path) => {
      try {
        return [path, JSON.parse(readFileSync(resolve(root, path), "utf8"))];
      } catch {
        return [path, undefined];
      }
    });

/**
 * Findings for one list the page names against the list that exists: a
 * name named twice, named but absent, or present but not named.
 * @param {Readonly<{ actual: ReadonlyArray<string>; named: ReadonlyArray<string>; owner: string; subject: string }>} lists
 * @returns {ReadonlyArray<string>}
 */
const compareLists = ({ actual, named, owner, subject }) => [
  ...named
    .filter((name, index) => named.indexOf(name) !== index)
    .map(
      (name) =>
        `${architecturePage}: names ${name} twice among the ${subject}; keep one`,
    ),
  ...named
    .filter((name) => !actual.includes(name))
    .map(
      (name) =>
        `${architecturePage}: names ${name} among the ${subject}, but it is not in ${owner}; fix the page`,
    ),
  ...actual
    .filter((name) => !named.includes(name))
    .map(
      (name) =>
        `${architecturePage}: does not name ${name} among the ${subject}, which ${owner} has; add it to the page`,
    ),
];

/** The contents of a text's code spans. @param {string} [text] */
const codeSpans = (text = "") =>
  [...text.matchAll(/`([^`\n]+)`/gu)].map(([, name = ""]) => name);

/**
 * Each bullet of the list after `marker`, as its label and its leading code
 * spans: `- <label>: <code span>, <code span>`. Blank lines may separate
 * bullets; the first paragraph line ends the list.
 * @param {string} page @param {string} marker
 * @returns {ReadonlyArray<readonly [string, ReadonlyArray<string>]> | false}
 */
const labelledList = (page, marker) => {
  const start = page.indexOf(`\n${marker}\n`);
  if (start < 0) return false;
  const lines = page.slice(start + marker.length + 2).split("\n");
  const end = lines.findIndex((line) => /^[^\s-]/u.test(line));
  return lines
    .slice(0, end < 0 ? lines.length : end)
    .join("\n")
    .split(/^- /mu)
    .slice(1)
    .map((bullet) => {
      const [label = "", rest = ""] = bullet
        .replaceAll(/\s+/gu, " ")
        .split(/:(.*)/su);
      const ids = /^`[^`]+`(?:(?:,\s*and\s+|,\s*|\s+and\s+)`[^`]+`)*/u.exec(
        rest.trim(),
      );
      return [label.trim(), codeSpans(ids?.[0])];
    });
};

/**
 * The stated count and the names of the published package sentence.
 * @param {string} root @param {RegExpExecArray} sentence
 * @returns {ReadonlyArray<string>}
 */
const packageFindings = (root, [, count = "", list = ""]) => {
  const named = codeSpans(list);
  const manifests = packageManifests(root);
  const broken = manifests.flatMap(([path, manifest]) =>
    manifest === undefined
      ? [
          `${path}: cannot be parsed to check the published packages; fix its JSON`,
        ]
      : [],
  );
  if (broken.length > 0) return broken;
  return [
    ...(statedNumber(count) === named.length
      ? []
      : [
          `${architecturePage}: says "${count}" published packages but names ${String(named.length)}; update the page`,
        ]),
    ...compareLists({
      actual: manifests.flatMap(([, manifest]) =>
        manifest?.private !== true && typeof manifest?.name === "string"
          ? [manifest.name]
          : [],
      ),
      named,
      owner: "the public workspace packages",
      subject: "published packages",
    }),
  ];
};

/** @typedef {ReadonlyArray<Readonly<{ ci: string; id: string }>>} PageChecks */

/**
 * Each CI job's checks on the page against the checks whose `ci` names it.
 * @param {ReadonlyArray<readonly [string, ReadonlyArray<string>]>} stages
 * @param {PageChecks} checks
 * @returns {ReadonlyArray<string>}
 */
const stageFindings = (stages, checks) => {
  const jobs = new Set(checks.map(({ ci }) => ci));
  return [
    ...stages
      .filter(([label]) => !jobs.has(label))
      .map(
        ([label]) =>
          `${architecturePage}: lists a CI job "${label}" that no check's ci field in scripts/quality/arch/architecture-manifest.mjs names; fix the page`,
      ),
    ...[...jobs].flatMap((label) =>
      compareLists({
        actual: checks.filter(({ ci }) => ci === label).map(({ id }) => id),
        named: stages
          .filter(([name]) => name === label)
          .flatMap(([, ids]) => ids),
        owner: "scripts/quality/arch/architecture-manifest.mjs",
        subject: `"${label}" checks`,
      }),
    ),
  ];
};

/**
 * Findings for the target architecture page's lists that drift from the
 * repository: the published package names against the public workspace
 * packages, and each CI job's checks against the manifest's `ci` fields.
 * @param {Readonly<{ checks: PageChecks; root?: string }>} options
 * @returns {ReadonlyArray<string>}
 */
export const checkArchitecturePageDrift = ({
  checks,
  root = repositoryRoot,
}) => {
  const page = readText(root, architecturePage);
  if (page === false) return [`${architecturePage}: cannot be read`];
  const packages =
    /The\s+(\w+)\s+published\s+package\s+names\s+stay:([^.]+)\./u.exec(page);
  const stages = labelledList(page, "Where each check runs in CI:");
  if (packages === null || stages === false)
    return [
      `${architecturePage}: no ${packages === null ? '"The <count> published package names stay: ..." sentence' : '"Where each check runs in CI:" list'}; restore it or update scripts/quality/documentation/documentation-drift.mjs`,
    ];
  return [...packageFindings(root, packages), ...stageFindings(stages, checks)];
};
