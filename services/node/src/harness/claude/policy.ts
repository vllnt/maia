import { isAbsolute, relative, resolve, sep } from "node:path";

import { Predicate } from "effect";

/** The built-in tools a reading worker may call; every other tool is off. */
export const READ_ONLY_TOOLS = ["Glob", "Grep", "Read"] as const;

/**
 * An allowed call may carry a rewritten input: Grep and Glob without a path
 * search the worktree explicitly instead of whatever Claude would default to.
 */
export type ToolDecision =
  | { readonly allowed: false; readonly reason: string }
  | {
      readonly allowed: true;
      readonly updatedInput?: Readonly<Record<string, unknown>>;
    };

/** Resolves symlinks; undefined when the path does not exist. */
export type Realpath = (path: string) => string | undefined;

type GuardInput = {
  readonly realpath: Realpath;
  readonly tool: string;
  readonly toolInput: unknown;
  readonly worktree: string;
};

const allowed: ToolDecision = { allowed: true };
const deny = (reason: string): ToolDecision => ({ allowed: false, reason });

const field = (input: unknown, name: string): unknown =>
  Predicate.isObject(input) ? Reflect.get(input, name) : undefined;

/** Pins a search tool's root to the worktree when Claude left it implicit. */
const pinnedSearchRoot = (input: GuardInput): ToolDecision =>
  input.tool !== "Read" &&
  Predicate.isObject(input.toolInput) &&
  field(input.toolInput, "path") === undefined
    ? {
        allowed: true,
        updatedInput: { ...input.toolInput, path: input.worktree },
      }
    : allowed;

const within = (worktree: string, path: string): boolean => {
  const relation = relative(worktree, path);
  return (
    relation === "" || (!relation.startsWith("..") && !isAbsolute(relation))
  );
};

const insideWorktree = (input: GuardInput, candidate: unknown): boolean => {
  if (candidate === undefined) return true;
  if (typeof candidate !== "string" || candidate.length === 0) return false;
  const absolute = resolve(input.worktree, candidate);
  if (!within(input.worktree, absolute)) return false;
  const real = input.realpath(absolute);
  return real === undefined || within(input.worktree, real);
};

/** A glob stays relative to its search root and never climbs out of it. */
const safePattern = (pattern: unknown): boolean =>
  pattern === undefined ||
  (typeof pattern === "string" &&
    !isAbsolute(pattern) &&
    !pattern.startsWith("~") &&
    !pattern.split(/[/\\]/u).includes("..") &&
    !pattern.includes(`${sep}..`));

const pathFor = (tool: string, toolInput: unknown): unknown =>
  tool === "Read" ? field(toolInput, "file_path") : field(toolInput, "path");

/**
 * Decides one tool call for Maia's read profile: Read, Grep and Glob, and
 * each path's real location must stay inside the Session worktree.
 */
export const guardToolUse = (input: GuardInput): ToolDecision => {
  if (!(READ_ONLY_TOOLS as readonly string[]).includes(input.tool))
    return deny(`${input.tool} is not available to a read-only Maia worker.`);
  if (
    input.tool === "Read" &&
    field(input.toolInput, "file_path") === undefined
  )
    return deny("Read needs a file path inside the worktree.");
  if (!insideWorktree(input, pathFor(input.tool, input.toolInput)))
    return deny("The path is outside the Session worktree.");
  const patterns = [
    field(input.toolInput, "pattern"),
    field(input.toolInput, "glob"),
  ];
  if (input.tool !== "Grep" && !safePattern(patterns[0]))
    return deny("The glob pattern leaves the Session worktree.");
  return safePattern(patterns[1])
    ? pinnedSearchRoot(input)
    : deny("The glob filter leaves the Session worktree.");
};
