/**
 * Product copy speaks the person's words. A gap id ("(G07)", "WT5",
 * "SK-9", "M-2") or a Node operation id ("session.history.read") in a
 * string a screen can show reads as a bug or a leak of internals, so the
 * lint stops it in `src/`. Gap ids and operation names belong in a
 * comment; a CLI command (`maia …`) stays in the copy where one exists.
 */

import type { Linter, Rule } from "eslint";

import { retiredWordOf } from "../../src/words/words.ts";

/** A gap id from the runtime-asks lists: `(G07)`, `(N3)`, `G12`, `WT5`, `SK-9`, `M-2`. */
const GAP = /\((?:G|N|O|U|WT|SK)\d+|\bG\d{2}\b|\bWT\d+\b|\b(?:SK|M)-\d+\b/u;

/** A dotted operation id inside prose, such as `session.history.read` or `pr.merge`. */
const OPERATION =
  /(?<![\w/~@.-])[a-z][a-zA-Z]+(?:\.[a-z][a-zA-Z]+){1,4}(?![\w/@-]|\.[a-z])/gu;

/** A file name that looks dotted (`AGENTS.md`, `skills-lock.json`) is not an operation. */
const FILE = /\.(?:css|html|json|lock|md|m?js|sh|toml|tsx?|txt|ya?ml)$/u;

/** Class lists and CSS (`[&>button.absolute]`, `var(...)`) are not copy. */
const STYLE = /\b(?:oklch|var)\(|\[&/u;

/** What in `text` is an internal code, if anything: the gap id, else the first operation id in prose. */
export const internalCodeOf = (text: string): string | undefined => {
  const gap = GAP.exec(text);
  if (gap !== null) return gap[0];
  if (!/\s/u.test(text.trim()) || STYLE.test(text)) return undefined;
  return [...text.matchAll(OPERATION)]
    .map(([found]) => found)
    .find((found) => !FILE.test(found));
};

const MESSAGE =
  "Internal code “{{found}}” in product copy. Say it in the person's words (\"isn't available yet\"); keep a CLI command (`maia …`) where one exists, and move gap ids and operation names into a comment.";

const check = (context: Rule.RuleContext, node: Rule.Node, text: unknown) => {
  const found = typeof text === "string" ? internalCodeOf(text) : undefined;
  if (found !== undefined)
    context.report({ data: { found }, messageId: "internalCode", node });
};

/** The rule: string literals, template text and JSX text in shipped source. */
export const noInternalCodes: Rule.RuleModule = {
  create: (context) => ({
    // JSX text has no node type in ESLint's own types; its `value` is the text.
    ["JSXText"]: (node: Rule.Node & { readonly value?: unknown }) => {
      check(context, node, node.value);
    },
    ["Literal"]: (node) => {
      check(context, node, node.value);
    },
    ["TemplateElement"]: (node) => {
      check(context, node, node.value.cooked);
    },
  }),
  meta: {
    messages: { internalCode: MESSAGE },
    schema: [],
    type: "problem",
  },
};

const RETIRED_MESSAGE =
  "“{{found}}” is a retired word for this state or concept. Use {{use}}, from STATE_WORDS in src/words/words.ts (one word per thing, everywhere).";

const checkWord = (
  context: Rule.RuleContext,
  node: Rule.Node,
  text: unknown,
) => {
  const retired = typeof text === "string" ? retiredWordOf(text) : undefined;
  if (retired !== undefined)
    context.report({
      data: { found: String(text).trim(), use: retired.use },
      messageId: "retiredWord",
      node,
    });
};

/** The rule: a screen's string literals, template text and JSX text use no retired synonym. */
export const oneWord: Rule.RuleModule = {
  create: (context) => ({
    ["JSXText"]: (node: Rule.Node & { readonly value?: unknown }) => {
      checkWord(context, node, node.value);
    },
    ["Literal"]: (node) => {
      checkWord(context, node, node.value);
    },
    ["TemplateElement"]: (node) => {
      checkWord(context, node, node.value.cooked);
    },
  }),
  meta: {
    messages: { retiredWord: RETIRED_MESSAGE },
    schema: [],
    type: "problem",
  },
};

/** The source a screen shows; tests and fixtures may quote old words. */
const IGNORES = ["src/**/*.test.{ts,tsx}", "src/**/testing/**"];

/** The flat-config blocks for `src/`: no internal codes anywhere, and one word per state on the shell's screens. */
export const productCopy: readonly Linter.Config[] = [
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: IGNORES,
    plugins: {
      ["maia-copy"]: {
        rules: {
          ["no-internal-codes"]: noInternalCodes,
          ["one-word"]: oneWord,
        },
      },
    },
    rules: { ["maia-copy/no-internal-codes"]: "error" },
  },
  {
    // The legacy screens (threads, updater) keep their words until they go.
    files: [
      "src/preview-shell/**/*.{ts,tsx}",
      "src/session-state/**/*.ts",
      "src/shell-data/**/*.{ts,tsx}",
    ],
    ignores: [...IGNORES, "src/words/words.ts"],
    rules: { ["maia-copy/one-word"]: "error" },
  },
];
