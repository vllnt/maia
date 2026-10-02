import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

import { Predicate } from "effect";

/** The built-in tools a reading worker may call; every other tool is off. */
export const READ_ONLY_TOOLS = ["Glob", "Grep", "Read"] as const;

/**
 * The built-in tools a coding worker may call: the read tools, the file
 * editors confined to the worktree, and Bash inside Claude's sandbox.
 */
export const WRITE_TOOLS = [
  ...READ_ONLY_TOOLS,
  "Bash",
  "Edit",
  "NotebookEdit",
  "Write",
] as const;

const EDIT_TOOLS = new Set(["Edit", "NotebookEdit", "Write"]);

/** The tools a worker with this access may call. */
export const toolsFor = (
  access: "read" | "write",
): readonly (typeof WRITE_TOOLS)[number][] =>
  access === "write" ? WRITE_TOOLS : READ_ONLY_TOOLS;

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
  readonly access?: "read" | "write";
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

/**
 * The real location of a path that may not exist yet: the nearest existing
 * ancestor resolved through its symlinks, then the missing tail.
 */
const realLocation = (realpath: Realpath, path: string): string => {
  const real = realpath(path);
  if (real !== undefined) return real;
  const parent = dirname(path);
  return parent === path
    ? path
    : resolve(realLocation(realpath, parent), relative(parent, path));
};

/**
 * Claude expands a leading `~` to the user's home itself, so a path that
 * starts with one never counts as worktree-relative.
 */
const insideWorktree = (input: GuardInput, candidate: unknown): boolean => {
  if (candidate === undefined) return true;
  if (
    typeof candidate !== "string" ||
    candidate.length === 0 ||
    candidate.startsWith("~")
  )
    return false;
  const absolute = resolve(input.worktree, candidate);
  return (
    within(input.worktree, absolute) &&
    within(input.worktree, realLocation(input.realpath, absolute))
  );
};

/** Git metadata stays Maia's: no edit may touch a `.git` entry. */
const touchesGitMetadata = (worktree: string, path: string): boolean =>
  relative(worktree, resolve(worktree, path)).split(/[/\\]/u).includes(".git");

/** A glob stays relative to its search root and never climbs out of it. */
const safePattern = (pattern: unknown): boolean =>
  pattern === undefined ||
  (typeof pattern === "string" &&
    !isAbsolute(pattern) &&
    !pattern.startsWith("~") &&
    !pattern.split(/[/\\]/u).includes("..") &&
    !pattern.includes(`${sep}..`));

const pathFor = (tool: string, toolInput: unknown): unknown => {
  if (tool === "NotebookEdit") return field(toolInput, "notebook_path");
  return tool === "Read" || EDIT_TOOLS.has(tool)
    ? field(toolInput, "file_path")
    : field(toolInput, "path");
};

const guardReadTool = (input: GuardInput): ToolDecision => {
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

const guardEditTool = (input: GuardInput): ToolDecision => {
  const path = pathFor(input.tool, input.toolInput);
  if (typeof path !== "string" || path.length === 0)
    return deny(`${input.tool} needs a file path inside the worktree.`);
  if (!insideWorktree(input, path))
    return deny("The path is outside the Session worktree.");
  return touchesGitMetadata(input.worktree, path)
    ? deny("Git metadata belongs to Maia; edit the files, not .git.")
    : allowed;
};

/** Bash stays inside Claude's sandbox; the guard refuses a request to leave it. */
const guardBash = (input: GuardInput): ToolDecision =>
  field(input.toolInput, "dangerouslyDisableSandbox") === true
    ? deny("Commands run inside the Session sandbox, never outside it.")
    : allowed;

/**
 * Decides one tool call for Maia's worker profiles. A reading worker gets
 * Read, Grep and Glob; a coding worker also gets the editors and sandboxed
 * Bash. Each path's real location must stay inside the Session worktree.
 */
export const guardToolUse = (input: GuardInput): ToolDecision => {
  const access = input.access ?? "read";
  if (!(toolsFor(access) as readonly string[]).includes(input.tool))
    return deny(
      `${input.tool} is not available to a ${access === "write" ? "coding" : "read-only"} Maia worker.`,
    );
  if (input.tool === "Bash") return guardBash(input);
  return EDIT_TOOLS.has(input.tool)
    ? guardEditTool(input)
    : guardReadTool(input);
};
