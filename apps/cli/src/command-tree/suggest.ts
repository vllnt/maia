import { findNode, type TreeNode, treeNodes } from "./tree/index.js";

const PATH_WORD = /^[a-z][a-z0-9-]*$/u;
const MAXIMUM_SUGGESTIONS = 3;

/** Words a retired path used that no tree word resembles. */
const RETIRED_WORDS: ReadonlyMap<string, readonly string[]> = new Map([
  ["add", ["register", "install", "attach"]],
  ["limit", ["capacity"]],
  ["recovery", ["doctor"]],
  ["signin", ["login"]],
]);

/** One word's stem: two-phase suffixes and a plural dropped. */
const stem = (word: string): string =>
  word.replace(/-(?:preview|confirm)$/u, "").replace(/s$/u, "");

const commonPrefix = (left: string, right: string, at = 0): number =>
  at < left.length && left[at] === right[at]
    ? commonPrefix(left, right, at + 1)
    : at;

/** Two words name the same thing: equal stems, a shared kebab part, or a long common prefix. */
const resembles = (typed: string, name: string): boolean => {
  const [left, right] = [stem(typed), stem(name)];
  if (left === right) return true;
  if (name.split("-").some((part) => stem(part) === left)) return true;
  const shared = commonPrefix(left, right);
  return shared >= 4 && shared >= Math.min(left.length, right.length) - 2;
};

const typedWords = (word: string): readonly string[] => [
  word,
  ...(RETIRED_WORDS.get(word) ?? []),
];

const matches = (node: TreeNode, word: string): boolean =>
  typedWords(word).some((typed) =>
    node.path.some((name) => resembles(typed, name)),
  );

/** How a node's own name answers the typed word: 2 the same stem, 1 alike, 0 its path alone. */
const strength = (node: TreeNode, word: string): number => {
  const typed = typedWords(word);
  if (typed.some((each) => stem(each) === stem(node.name))) return 2;
  return typed.some((each) => resembles(each, node.name)) ? 1 : 0;
};

/** A group with one child stands for that child, down to a leaf. */
const collapse = (node: TreeNode): TreeNode => {
  const [only, ...others] = node.children;
  return node.forms.length === 0 && only !== undefined && others.length === 0
    ? collapse(only)
    : node;
};

/**
 * Paths a mistyped or retired command probably meant: the nodes naming
 * the unknown word that hold the most typed words, those whose own name
 * answers it first. Suggestions never run.
 */
export const suggestPaths = (tokens: readonly string[]): readonly string[] => {
  const words = tokens.filter((token) => PATH_WORD.test(token));
  const { consumed } = findNode(tokens);
  const unknown = tokens[consumed];
  if (unknown === undefined || !PATH_WORD.test(unknown)) return [];
  const scored = treeNodes()
    .filter((node) => matches(node, unknown))
    .map((node) => ({
      node,
      score: words.filter((word) => matches(node, word)).length,
      strength: strength(node, unknown),
    }));
  const best = Math.max(0, ...scored.map(({ score }) => score));
  const top = scored.filter(({ score }) => score === best);
  const strongest = Math.max(0, ...top.map((entry) => entry.strength));
  const paths = top
    .filter((entry) => entry.strength === strongest)
    .toSorted(
      (left, right) =>
        Number(right.node.forms.length > 0) -
          Number(left.node.forms.length > 0) ||
        left.node.path.length - right.node.path.length,
    )
    .map(({ node }) => `maia ${collapse(node).path.join(" ")}`);
  return [...new Set(paths)].slice(0, MAXIMUM_SUGGESTIONS);
};

/** The usage error for a path that names no command, with any suggestions. */
export const unknownPathMessage = (tokens: readonly string[]): string => {
  const { consumed, node } = findNode(tokens);
  const unknown = tokens[consumed];
  const children = node.children.map((child) => child.name).join(", ");
  if (unknown === undefined)
    return `'maia ${node.path.join(" ")}' takes a command: ${children}.`;
  if (unknown.startsWith("-"))
    return node.path.length === 0
      ? `Unknown option '${unknown}'.`
      : `'maia ${node.path.join(" ")}' takes a command: ${children}.`;
  const suggestions = suggestPaths(tokens);
  if (suggestions.length > 0)
    return `Unknown command '${unknown}'. Did you mean ${suggestions.map((path) => `'${path}'`).join(", ")}?`;
  return node.path.length === 0
    ? `Unknown command '${unknown}'.`
    : `Unknown command '${unknown}'; 'maia ${node.path.join(" ")}' takes: ${children}.`;
};
