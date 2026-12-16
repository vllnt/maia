import { posix } from "node:path";

import type { ToolRule } from "@maiaos/protocol";

/**
 * What a request asks, as a Project's tool rules read it: the command it
 * runs, or the files it writes. A request without one meets no rule.
 */
export type ToolRuleSubject =
  | { readonly command: string; readonly kind: "command" }
  | { readonly kind: "file_change"; readonly paths: readonly string[] };

/** A rule's automatic decision: its 1-based number in the file, and the rule. */
export type ToolRuleMatch = {
  readonly action: "allow" | "deny";
  readonly number: number;
  readonly rule: ToolRule;
};

/** Shell operators that start another command: each part meets the rules on its own. */
const SEPARATORS = /&&|\|\||[;&|\n]/u;
/** Substitutions and redirections hide what runs, so a command with one is never allowed. */
const OPAQUE = /`|\$\(|[<>]/u;

const words = (text: string): string => text.trim().replaceAll(/\s+/gu, " ");

const startsWith = (command: string, prefix: string): boolean =>
  command === prefix || command.startsWith(`${prefix} `);

const segmentPattern = (segment: string): RegExp =>
  new RegExp(
    `^${segment.replaceAll(/[.+^${}()|[\]\\*?]/gu, (character) => {
      if (character === "*") return "[^/]*";
      if (character === "?") return "[^/]";
      return `\\${character}`;
    })}$`,
    "u",
  );

/** A wildcard never matches `..`: a path outside the worktree takes a literal `..`. */
const segmentMatches = (pattern: string, segment: string): boolean =>
  pattern === segment ||
  (segment !== ".." && segmentPattern(pattern).test(segment));

const globMatches = (
  pattern: readonly string[],
  path: readonly string[],
): boolean => {
  const [head, ...rest] = pattern;
  if (head === undefined) return path.length === 0;
  if (head === "**")
    return Array.from({ length: path.length + 1 }, (_, index) => index).some(
      (index) =>
        !path.slice(0, index).includes("..") &&
        globMatches(rest, path.slice(index)),
    );
  const [first, ...remaining] = path;
  return (
    first !== undefined &&
    segmentMatches(head, first) &&
    globMatches(rest, remaining)
  );
};

const pathSegments = (path: string): string[] =>
  path.split("/").filter((segment) => segment !== "" && segment !== ".");

const matches = (rule: ToolRule, item: string): boolean =>
  rule.kind === "command"
    ? startsWith(item, words(rule.prefix))
    : globMatches(pathSegments(rule.path), pathSegments(item));

/** The command's parts, or each written path relative to the worktree root. */
const itemsOf = (subject: ToolRuleSubject, root: string): string[] =>
  subject.kind === "command"
    ? subject.command
        .split(SEPARATORS)
        .map(words)
        .filter((part) => part !== "")
    : subject.paths.map((path) =>
        posix.relative(root, posix.resolve(root, path)),
      );

/**
 * The first rule of the subject's kind that matches each part. A deny on
 * any part denies; an allow needs every part allowed, and a command whose
 * substitutions or redirections hide what runs is never allowed. Anything
 * else, an `ask` rule included, leaves the request to a person, as without
 * rules.
 */
export const matchToolRules = (
  rules: readonly ToolRule[],
  subject: ToolRuleSubject,
  root: string,
): ToolRuleMatch | undefined => {
  const items = itemsOf(subject, root);
  if (items.length === 0) return undefined;
  const firsts = items.map((item) =>
    rules.findIndex(
      (rule) => rule.kind === subject.kind && matches(rule, item),
    ),
  );
  const at = (index: number) => {
    const rule = rules[index];
    return rule === undefined ? undefined : { index, rule };
  };
  const found = firsts.map(at);
  const denied = found.find((match) => match?.rule.action === "deny");
  if (denied !== undefined)
    return { action: "deny", number: denied.index + 1, rule: denied.rule };
  const opaque = subject.kind === "command" && OPAQUE.test(subject.command);
  const [first] = found;
  return !opaque &&
    first !== undefined &&
    found.every((match) => match?.rule.action === "allow")
    ? { action: "allow", number: first.index + 1, rule: first.rule }
    : undefined;
};
