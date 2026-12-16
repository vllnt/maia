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

/** The shells Codex wraps each command in, as `/bin/zsh -lc '<command>'`. */
const SHELLS = new Set(["bash", "sh", "zsh"]);
const WRAPPED = /^\s*(\S+)\s+-l?c\s+(\S.*?)\s*$/su;
/** One piece of a shell word: a quoted run, an escaped character, or plain characters. */
const WORD_PIECE = /'[^']*'|"(?:[^"\\]|\\.)*"|\\.|[^\s;&|<>()`$'"\\]+/gsu;
const ONE_WORD = new RegExp(`^(?:${WORD_PIECE.source})+$`, "su");

const unquoted = (piece: string): string => {
  if (piece.startsWith("'")) return piece.slice(1, -1);
  if (piece.startsWith('"'))
    return piece.slice(1, -1).replaceAll(/\\([\n"$\\`])/gu, "$1");
  return piece.startsWith("\\") ? piece.slice(1) : piece;
};

/** The one shell word `text` spells, quotes removed; none when it holds more, or an unquoted operator. */
const oneWord = (text: string): string | undefined =>
  ONE_WORD.test(text)
    ? Array.from(text.matchAll(WORD_PIECE), ([piece]) => unquoted(piece)).join(
        "",
      )
    : undefined;

/**
 * The command inside one `sh`, `bash` or `zsh` wrapper run with `-c` or
 * `-lc`, by name or by path; any other command unchanged.
 */
export const unwrapShell = (command: string): string => {
  const [, shell = "", script = ""] = WRAPPED.exec(command) ?? [];
  if (!SHELLS.has(posix.basename(shell))) return command;
  return oneWord(script) ?? command;
};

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

/** Where a request runs: its worktree, and the roots whose `.maia` folder no rule allows a change to. */
export type ToolRulePlace = {
  readonly guardedRoots?: readonly string[];
  readonly root: string;
};

const MAIA_FOLDER = ".maia";

/** A change that names, or writes inside, a `.maia` folder the rules guard, by case-blind text. */
const touchesMaia = (
  subject: ToolRuleSubject,
  { guardedRoots, root }: ToolRulePlace,
): boolean => {
  if (subject.kind === "command")
    return subject.command.toLowerCase().includes(MAIA_FOLDER);
  const folders = (guardedRoots ?? [root]).map((guarded) =>
    posix.join(guarded, MAIA_FOLDER).toLowerCase(),
  );
  return subject.paths.some((path) => {
    const written = posix.resolve(root, path).toLowerCase();
    return folders.some(
      (folder) => written === folder || written.startsWith(`${folder}/`),
    );
  });
};

/** The command's parts, or each written path relative to the worktree root. */
const itemsOf = (subject: ToolRuleSubject, root: string): string[] =>
  subject.kind === "command"
    ? unwrapShell(subject.command)
        .split(SEPARATORS)
        .map(words)
        .filter((part) => part !== "")
    : subject.paths.map((path) =>
        posix.relative(root, posix.resolve(root, path)),
      );

/** Whether a rule may allow the whole request: never a hidden command, never a change to `.maia`. */
const allowable = (subject: ToolRuleSubject, place: ToolRulePlace): boolean =>
  !(subject.kind === "command" && OPAQUE.test(unwrapShell(subject.command))) &&
  !touchesMaia(subject, place);

/**
 * The first rule of the subject's kind that matches each part. A deny on
 * any part denies; an allow needs every part allowed, and a command whose
 * substitutions or redirections hide what runs, or a change to a guarded
 * `.maia` folder, is never allowed. Anything else, an `ask` rule included,
 * leaves the request to a person, as without rules.
 */
export const matchToolRules = (
  rules: readonly ToolRule[],
  subject: ToolRuleSubject,
  place: ToolRulePlace,
): ToolRuleMatch | undefined => {
  const items = itemsOf(subject, place.root);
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
  const [first] = found;
  return allowable(subject, place) &&
    first !== undefined &&
    found.every((match) => match?.rule.action === "allow")
    ? { action: "allow", number: first.index + 1, rule: first.rule }
    : undefined;
};
