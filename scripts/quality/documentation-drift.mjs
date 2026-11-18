import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { repositoryRoot } from "../dev/environment.mjs";
import { runChecked } from "../lib/process.mjs";

import {
  parseDesktopConfirmationExemptions,
  parseDesktopReviewedMethods,
  parseProtocolMethods,
} from "./registry-parity.mjs";

const desktopReadme = "apps/desktop/README.md";
const tauriHandlers = "apps/desktop/src-tauri/src/lib.rs";
const desktopMethods = "apps/desktop/src-tauri/src/node_methods.rs";
const requestMethods = "packages/protocol/src/local-node/node-api/methods.ts";
const numberWords =
  "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty".split(
    " ",
  );
const siteRoadmapPattern = /maia-os\.vllnt\.com\/(?:[a-z]{2}\/)?docs\/roadmap/u;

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
      .matchAll(/\b[a-z_]+::[a-z_]+\b/gu),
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
        command.startsWith("dictation_bridge::"),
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
      `${document}: no statement of the ${subject} count matches ${String(pattern)}; update the claim table in scripts/quality/documentation-drift.mjs`,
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

/** @param {string} root */
const listMarkdownPaths = (root) =>
  runChecked({
    arguments: [
      "ls-files",
      "--cached",
      "--others",
      "--exclude-standard",
      "-z",
      "--",
      "*.md",
    ],
    command: "git",
    cwd: root,
  })
    .split("\0")
    .filter((path) => path.length > 0 && existsSync(resolve(root, path)));

/** @param {string} root @param {string} path */
const checkSiteRoadmapLinks = (root, path) =>
  (readText(root, path) || "")
    .split("\n")
    .flatMap((line, index) =>
      siteRoadmapPattern.test(line)
        ? [
            `${path}:${String(index + 1)}: link to the old site roadmap; link the repository ROADMAP.md with a relative path instead`,
          ]
        : [],
    );

/**
 * Findings for a stated count that differs from the code, and for a Markdown
 * link to the old site roadmap.
 * @param {Readonly<{ root?: string }>} [options]
 * @returns {ReadonlyArray<string>}
 */
export const checkDocumentationDrift = ({ root = repositoryRoot } = {}) => [
  ...countClaims.flatMap((claim) => checkCountClaim(root, claim)),
  ...listMarkdownPaths(root).flatMap((path) =>
    checkSiteRoadmapLinks(root, path),
  ),
];
