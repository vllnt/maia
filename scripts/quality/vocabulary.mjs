import { execFileSync } from "node:child_process";
import console from "node:console";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";

/**
 * The Workspace vocabulary rename, in three ordered steps:
 * 1. the folder of one repository (`WorkspaceCheckout`) becomes `CheckoutFolder`;
 * 2. the project workspace becomes a checkout;
 * 3. the Container becomes a Workspace.
 * A word takes its new meaning after the step that frees it has landed, so a
 * step's inputs (old names) are a later step's outputs. This file owns the
 * rules: `scripts/dev/vocabulary-codemod.mjs` applies one step, and this guard
 * fails when a landed step's old names come back. `pnpm check:static` runs it.
 *
 * @typedef {1 | 2 | 3} Step
 * @typedef {Readonly<{ from: string; line: number; to: string }>} Change
 * @typedef {Readonly<{ pattern: RegExp; reason: string }>} Allowed
 * @typedef {Readonly<{ pattern: RegExp; single: boolean; to: string }>} SegmentRule
 */

/** Steps whose rename is on main; each slice adds its own, and the guard enforces these. @type {ReadonlyArray<Step>} */
export const LANDED_STEPS = [];

/**
 * Each step's rules. `segments` are camelCase names, matched inside an
 * identifier in its camel, Pascal, SCREAMING_SNAKE and snake forms, at a word
 * boundary, keeping a plural `s`. A one-word segment matches inside a longer
 * identifier, never alone (`Container` the word, CSS `container`).
 * `literals` are exact strings: `kebab` ones may sit inside a longer kebab
 * name or a path, `exact` ones (operation IDs, flags, commands) may not.
 * @type {Readonly<Record<Step, Readonly<{ exact: ReadonlyArray<readonly [string, string]>; kebab: ReadonlyArray<readonly [string, string]>; segments: ReadonlyArray<readonly [string, string]> }>>>}
 */
export const steps = {
  1: {
    exact: [],
    kebab: [["workspace-checkout", "checkout-folder"]],
    segments: [
      ["workspaceCheckout", "checkoutFolder"],
      ["checkoutId", "checkoutFolderId"],
      ["checkoutMode", "folderMode"],
    ],
  },
  2: {
    exact: [
      ...[
        "list",
        "show",
        "select",
        "context.show",
        "membership.attach",
        "repository.attach",
        "execution.show",
        "execution.configure",
        "branches.list",
        "code-host.show",
        "code-host.access.show",
        "code-host.issues.list",
        "code-host.pull-requests.list",
        "selected",
        "execution.configured",
        "membership.attached",
        "repository.attached",
      ].map(
        (name) =>
          /** @type {const} */ ([`workspace.${name}`, `checkout.${name}`]),
      ),
      ["--workspace", "--checkout"],
      ["maia workspace", "maia checkout"],
    ],
    kebab: [
      ["project-workspace", "project-checkout"],
      ["expected-workspace-revision", "expected-checkout-revision"],
      ["expected-active-workspace-id", "expected-active-checkout-id"],
    ],
    segments: [
      ...[
        "Id",
        "Revision",
        "Unavailable",
        "List",
        "Show",
        "Select",
        "Context",
        "Membership",
        "Repository",
        "Execution",
        "Branches",
        "CodeHost",
        "SystemPrompt",
        "Schema",
        "EffectSchema",
        "Reference",
        "Snapshot",
        "Row",
      ].map(
        (word) =>
          /** @type {const} */ ([`workspace${word}`, `checkout${word}`]),
      ),
      ...["list", "show", "select", "attach", "configure", "project"].map(
        (verb) =>
          /** @type {const} */ ([`${verb}Workspace`, `${verb}Checkout`]),
      ),
    ],
  },
  3: {
    exact: [
      ...[
        "list",
        "show",
        "index.list",
        "create.preview",
        "create.confirm",
        "rename.preview",
        "rename.confirm",
        "created",
        "renamed",
      ].map(
        (name) =>
          /** @type {const} */ ([`container.${name}`, `workspace.${name}`]),
      ),
      ["maia.container/v1", "maia.workspace/v1"],
      ["--container", "--workspace"],
      ["maia container", "maia workspace"],
    ],
    kebab: [["expected-container-revision", "expected-workspace-revision"]],
    segments: [
      ["container", "workspace"],
      ["containerId", "workspaceId"],
      ["containerRevision", "workspaceRevision"],
      ["containerPreviews", "workspacePreviews"],
    ],
  },
};

/** Identifiers no step rewrites, whole-token matches. @type {ReadonlyArray<Allowed>} */
export const allowList = [
  { pattern: /team_?workspace/iu, reason: "Team Workspace stays as it is" },
  {
    pattern: /workspace[_-]?directory/iu,
    reason: "already names the organizational Workspace",
  },
  {
    pattern: /^(?:container|workspace|checkout)_(?:[a-z]*\d\w*)?$/u,
    reason: "a stored ID prefix or ID value, which never changes",
  },
  {
    pattern: /^MAIA_[A-Z0-9_]+$/u,
    reason: "environment variables keep their names",
  },
  {
    pattern:
      /chatgpt_workspace|sandbox_workspace|WorkspacePackage|Container(?:Image|Action)|(?:[Jj]ob|[Cc]omponent)Container/u,
    reason:
      "a third-party meaning (provider account, sandbox mode, package manager, CI container)",
  },
];

/** Paths no step touches: lock and package-manager files, CSS, shipped migrations, history and this tool. */
export const excludedPaths = [
  /(?:^|\/)pnpm-(?:lock|workspace)\.yaml$/u,
  /\.css$/u,
  /^services\/node\/src\/storage\/migrations\//u,
  /^CHANGELOG\.md$/u,
  /^scripts\/(?:quality\/vocabulary(?:\.test)?|dev\/vocabulary-codemod)\.mjs$/u,
];

/** @param {string} text */
const escape = (text) => text.replaceAll(/[$()*+.?[\\\]^{|}]/gu, "\\$&");

/** @param {string} camel */
const wordsOf = (camel) =>
  camel.split(/(?=[A-Z])/u).map((word) => word.toLowerCase());

/** A spelling keeps its plural: `s`, or `S` in SCREAMING case. @param {string} before @param {string} text @param {string} after */
const form = (before, text, after) => ({
  after,
  before,
  plural: text === text.toUpperCase() ? "S" : "s",
  text,
});

/**
 * The camel, Pascal, SCREAMING and snake spellings of a name, each with the
 * text that may precede and follow it inside an identifier.
 * @param {ReadonlyArray<string>} words
 */
const forms = (words) => {
  const pascal = words
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join("");
  const camel = pascal.charAt(0).toLowerCase() + pascal.slice(1);
  // A lone lower-case word followed by `_` is an ID value (`container_main`), not a name.
  const camelAfter = words.length > 1 ? "(?![a-z])" : "(?![a-z_])";
  const snake = words.join("_");
  return [
    form("^", camel, camelAfter),
    form("(?<=^|[a-z0-9])", pascal, "(?![a-z])"),
    form("(?<=^|_)", snake.toUpperCase(), "(?![A-Z0-9])"),
    ...(words.length > 1 ? [form("(?<=^|_)", snake, "(?![a-z0-9])")] : []),
  ];
};

/** @param {Step} step @returns {Array<SegmentRule>} */
const segmentRules = (step) =>
  steps[step].segments.flatMap(([from, to]) => {
    const source = wordsOf(from);
    const target = forms(wordsOf(to));
    return forms(source).map((form, index) => ({
      pattern: new RegExp(
        `${form.before}${escape(form.text)}(${form.plural}?)${form.after}`,
        "gu",
      ),
      single: source.length === 1,
      to: target[index]?.text ?? "",
    }));
  });

/** @param {Step} step */
const literalRules = (step) => [
  ...steps[step].exact.map(([from, to]) => ({
    pattern: new RegExp(`(?<![\\w$.-])${escape(from)}(?![\\w$-]|\\.\\w)`, "gu"),
    to,
  })),
  ...steps[step].kebab.map(([from, to]) => ({
    pattern: new RegExp(`(?<![\\w$])${escape(from)}(?![\\w$])`, "gu"),
    to,
  })),
];

/** Every old name of a step holds one of these words, so a line without one needs no work. @param {Step} step */
const hintOf = (step) => {
  const { exact, kebab, segments } = steps[step];
  const words = [...exact, ...kebab, ...segments].map(
    ([from]) => wordsOf(from.replaceAll(/^\W+/gu, ""))[0] ?? from,
  );
  return new RegExp([...new Set(words)].map(escape).join("|"), "iu");
};

/** @param {Step} step */
const compile = (step) => ({
  hint: hintOf(step),
  literals: literalRules(step),
  segments: segmentRules(step),
});

const compiled = { 1: compile(1), 2: compile(2), 3: compile(3) };

/** @param {string} token */
const isAllowed = (token) =>
  allowList.some(({ pattern }) => pattern.test(token));

/** @param {string} token @param {ReadonlyArray<SegmentRule>} segments */
const renameToken = (token, segments) =>
  isAllowed(token)
    ? token
    : segments.reduce(
        (current, { pattern, single, to }) =>
          current.replace(
            pattern,
            (
              /** @type {string} */ match,
              /** @type {string} */ plural,
              /** @type {number} */ offset,
            ) =>
              single && offset === 0 && match.length === current.length
                ? match
                : `${to}${plural}`,
          ),
        token,
      );

/**
 * Applies one step to a text, line by line, and lists each rename.
 * @param {string} text @param {Step} step @returns {{ changes: Array<Change>; text: string }}
 */
export const rewrite = (text, step) => {
  const { hint, literals, segments } = compiled[step];
  /** @type {Array<Change>} */
  const changes = [];
  const lines = text.split("\n").map((line, index) => {
    if (!hint.test(line)) return line;
    /** @param {string} from @param {string} to */
    const record = (from, to) => {
      if (from !== to) changes.push({ from, line: index + 1, to });
      return to;
    };
    return literals
      .reduce(
        (current, { pattern, to }) =>
          current.replace(pattern, (match) => record(match, to)),
        line,
      )
      .replaceAll(/[A-Za-z_$][\w$]*/gu, (token) =>
        record(token, renameToken(token, segments)),
      );
  });
  return { changes, text: lines.join("\n") };
};

/** Why a step may not run now, or empty: every earlier step must have landed, and no later one. @param {Step} step @param {ReadonlyArray<Step>} landed */
export const runnableProblem = (step, landed) => {
  const missing = [1, 2, 3].filter(
    (earlier) =>
      earlier < step && !landed.includes(/** @type {Step} */ (earlier)),
  );
  const later = landed.filter((other) => other > step);
  if (missing.length > 0)
    return `step ${String(step)} needs step ${missing.join(", ")} landed first`;
  return later.length > 0
    ? `step ${String(step)} would undo landed step ${later.join(", ")}`
    : "";
};

/** The tracked text files a step may touch. @param {string} root @returns {Array<string>} */
export const candidateFiles = (root) =>
  execFileSync("git", ["ls-files", "-z"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter(
      (path) =>
        path !== "" && !excludedPaths.some((pattern) => pattern.test(path)),
    );

/** A file's text; empty for a binary or unreadable file. @param {string} root @param {string} path */
export const readText = (root, path) => {
  try {
    const text = readFileSync(resolve(root, path), "utf8");
    return text.includes("\0") ? "" : text;
  } catch {
    return "";
  }
};

/**
 * One line per old name of a landed step.
 * @param {Readonly<{ files?: ReadonlyArray<string>; landed?: ReadonlyArray<Step>; root: string }>} options
 */
export const checkVocabulary = ({ files, landed = LANDED_STEPS, root }) => {
  if (landed.length === 0) return [];
  return (files ?? candidateFiles(root)).flatMap((path) => {
    const text = readText(root, path);
    return landed.flatMap((step) =>
      rewrite(text, step).changes.map(
        ({ from, line, to }) =>
          `${path}:${String(line)}: \`${from}\` is the old name; use \`${to}\` (vocabulary step ${String(step)}). ` +
          `Fix: node scripts/dev/vocabulary-codemod.mjs --step ${String(step)}, or add an allowList row with a reason.`,
      ),
    );
  });
};

if (isDirectRun(import.meta.url)) {
  const findings = checkVocabulary({ root: repositoryRoot });
  findings.forEach((finding) => {
    console.error(finding);
  });
  if (findings.length > 0) process.exitCode = 1;
  else
    console.log(
      LANDED_STEPS.length === 0
        ? "Vocabulary: no rename step has landed; nothing to enforce."
        : `Vocabulary: steps ${LANDED_STEPS.join(", ")} hold.`,
    );
}
