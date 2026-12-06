// Provenance: a reviewed port of an earlier private harness configuration
// extensions/pi-safety/destructive-guard.ts at commit
// b90808fbd2e51301ab8351367c69c5166c44ead7, rewritten without loops for the
// Maia lint rules (D-069).
import { dirname, resolve } from "node:path";

import {
  changedDirectory,
  type CommandUser,
  locateCommand,
} from "./command-wrappers.js";
import {
  expandHome,
  restoreLiterals,
  tokenizeSegments,
} from "./shell-tokens.js";

const COMMAND_CANDIDATE = /\b(?:bash|find|rm|sh)\b/u;
const DELETION_FLAG = /[rR]|-delete(?!\w)/u;

/**
 * Whether a word of the command holds a dash followed by an `r` or `R`
 * (`-rf`, `--recursive`, `-Rf`) or holds `-delete`. It reads word by word,
 * in linear time, since a pattern over the whole command backtracks
 * quadratically on a long run of dashes.
 */
const isDeletionCandidate = (command: string): boolean =>
  command.split(/\s/u).some((word) => {
    const dash = word.indexOf("-");
    return dash !== -1 && DELETION_FLAG.test(word.slice(dash));
  });
const WHOLE_CONTENT_SUFFIX = /\/(?:\*|\.\*|\{\*,\.\*\})\/?$/u;
const SHELLS = new Set(["bash", "sh"]);
const MAXIMUM_SHELL_DEPTH = 4;

export type DestructiveCommandInput = {
  readonly command: string;
  readonly cwd: string;
  readonly homeDir: string;
  readonly uid?: number;
};

export type DestructiveOperation = "find" | "rm";
export type GuardReasonCode =
  "PARSER_DEPTH_EXCEEDED" | "PROTECTED_ROOT_ERASURE";

export type GuardDecision =
  | { readonly decision: "allow" }
  | {
      readonly decision: "block";
      readonly operation: DestructiveOperation;
      readonly reasonCode: GuardReasonCode;
    };

type Invocation = {
  readonly cwd: string;
  readonly homeDirectory: string;
  readonly index: number;
  readonly tokens: readonly string[];
};

const allow = (): GuardDecision => ({ decision: "allow" });

const block = (operation: DestructiveOperation): GuardDecision => ({
  decision: "block",
  operation,
  reasonCode: "PROTECTED_ROOT_ERASURE",
});

const blockAtParserLimit = (command: string): GuardDecision => ({
  decision: "block",
  operation: /\bfind\b/u.test(command) ? "find" : "rm",
  reasonCode: "PARSER_DEPTH_EXCEEDED",
});

const protectedAncestors = (
  roots: ReadonlySet<string>,
  current: string,
): ReadonlySet<string> => {
  const next = new Set([...roots, current]);
  return current === "/" ? next : protectedAncestors(next, dirname(current));
};

const targetsProtectedRoot = (target: string, invocation: Invocation) => {
  const expanded = expandHome(target, invocation.homeDirectory).replace(
    WHOLE_CONTENT_SUFFIX,
    "",
  );
  if (/[*?[]/u.test(expanded)) return false;
  const roots = protectedAncestors(
    new Set(["/", "/root"]),
    resolve(invocation.homeDirectory),
  );
  return roots.has(resolve(invocation.cwd, expanded || "/"));
};

type RmArguments = {
  optionsEnded: boolean;
  recursive: boolean;
  readonly targets: string[];
};

const readRmArgument = (state: RmArguments, token: string): RmArguments => {
  if (state.optionsEnded || token === "-") {
    state.targets.push(token);
  } else if (token === "--") {
    state.optionsEnded = true;
  } else if (token.startsWith("--")) {
    state.recursive ||= token.length >= 3 && "--recursive".startsWith(token);
  } else if (token.startsWith("-")) {
    state.recursive ||= /^-[^-]*[rR]/u.test(token);
  } else {
    state.targets.push(token);
  }
  return state;
};

const inspectRm = (invocation: Invocation): GuardDecision => {
  const parsed = invocation.tokens
    .slice(invocation.index + 1)
    .reduce(readRmArgument, {
      optionsEnded: false,
      recursive: false,
      targets: [],
    });
  if (!parsed.recursive) return allow();
  return parsed.targets.some((target) =>
    targetsProtectedRoot(target, invocation),
  )
    ? block("rm")
    : allow();
};

const findStartPoints = (
  tokens: readonly string[],
  index: number,
  points: readonly string[],
): readonly string[] => {
  const token = tokens[index];
  if (token === undefined) return points;
  if (token === "--") return findStartPoints(tokens, index + 1, points);
  if (token === "-D") return findStartPoints(tokens, index + 2, points);
  if (/^-(?:[HLP]|O\d*)$/u.test(token)) {
    return findStartPoints(tokens, index + 1, points);
  }
  if (token.startsWith("-") || token === "!" || token === "(") return points;
  return findStartPoints(tokens, index + 1, [...points, token]);
};

const inspectFind = (invocation: Invocation): GuardDecision => {
  const arguments_ = invocation.tokens.slice(invocation.index + 1);
  if (!arguments_.includes("-delete")) return allow();
  const points = findStartPoints(invocation.tokens, invocation.index + 1, []);
  const targets = points.length === 0 ? ["."] : points;
  return targets.some((target) => targetsProtectedRoot(target, invocation))
    ? block("find")
    : allow();
};

const isCommandStringOption = (option: string): boolean =>
  option.startsWith("-") &&
  !option.startsWith("--") &&
  option.slice(1).includes("c");

const nestedShellCommand = (invocation: Invocation): string | undefined => {
  const { index, tokens } = invocation;
  const at = tokens.findIndex(
    (option, position) =>
      position > index &&
      position < tokens.length - 1 &&
      isCommandStringOption(option),
  );
  const command = at < 0 ? undefined : tokens[at + 1];
  return command === undefined ? undefined : restoreLiterals(command);
};

// The target of `cd`, the home directory without one, or undefined for an
// unknown option, which leaves the directory unchanged.
const cdTarget = (
  tokens: readonly string[],
  index: number,
  home: string,
): string | undefined => {
  const token = tokens[index];
  if (token === "--") return tokens[index + 1] ?? home;
  if (token === undefined) return home;
  if (/^-[LPe@]+$/u.test(token)) return cdTarget(tokens, index + 1, home);
  return token.startsWith("-") && token !== "-" ? undefined : token;
};

const cdDirectory = (invocation: Invocation): string => {
  const home = invocation.homeDirectory;
  const target = cdTarget(invocation.tokens, invocation.index + 1, home);
  return target === undefined
    ? invocation.cwd
    : changedDirectory(invocation.cwd, target, home);
};

type SegmentScan = {
  readonly cwd: string;
  readonly decision: GuardDecision;
};

type ScanContext = {
  readonly depth: number;
  readonly input: DestructiveCommandInput;
};

const inspectCommand = (
  invocation: Invocation,
  name: string,
  context: ScanContext,
): GuardDecision => {
  if (name === "rm") return inspectRm(invocation);
  if (name === "find") return inspectFind(invocation);
  if (!SHELLS.has(name)) return allow();
  const nested = nestedShellCommand(invocation);
  if (nested === undefined) return allow();
  const input = { ...context.input, command: nested, cwd: invocation.cwd };
  return inspectSegments(input, context.depth + 1);
};

const scanSegment = (
  scan: SegmentScan,
  tokens: readonly string[],
  context: ScanContext,
): SegmentScan => {
  if (scan.decision.decision === "block") return scan;
  const user: CommandUser = {
    homeDirectory: context.input.homeDir,
    ...(context.input.uid === undefined ? {} : { uid: context.input.uid }),
  };
  const located = locateCommand(tokens, scan.cwd, user);
  if (located === undefined) return scan;
  if (located.kind === "split") {
    const input = {
      ...context.input,
      command: located.command,
      cwd: located.cwd,
    };
    return { ...scan, decision: inspectSegments(input, context.depth + 1) };
  }
  const invocation = { ...located, homeDirectory: user.homeDirectory, tokens };
  if (located.name === "cd") return { ...scan, cwd: cdDirectory(invocation) };
  return {
    ...scan,
    decision: inspectCommand(invocation, located.name, context),
  };
};

const inspectSegments = (
  input: DestructiveCommandInput,
  depth: number,
): GuardDecision => {
  if (depth > MAXIMUM_SHELL_DEPTH) return blockAtParserLimit(input.command);
  const context = { depth, input };
  return tokenizeSegments(input.command).reduce(
    (scan, tokens) => scanSegment(scan, tokens, context),
    { cwd: input.cwd, decision: allow() },
  ).decision;
};

/**
 * Blocks recursive `rm` and `find -delete` against `/`, `/root`, the home
 * directory or one of its ancestors. It follows straight-line `cd`, the
 * `sudo`, `env`, `command` and `exec` wrappers and nested `sh -c` or
 * `bash -c` commands up to four levels, and blocks deeper nesting. This
 * tripwire guards against accidental loss; it gives no sandbox.
 */
export const inspectDestructiveCommand = (
  input: DestructiveCommandInput,
): GuardDecision =>
  COMMAND_CANDIDATE.test(input.command) && isDeletionCandidate(input.command)
    ? inspectSegments(input, 0)
    : allow();
