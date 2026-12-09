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

/**
 * Claude's tool search: it fetches a deferred tool's schema and grants no
 * call. A worker with Maia's MCP server gets it, because Claude shows tools
 * a group adds mid-turn as deferred ones, which it calls once fetched.
 */
export const TOOL_SEARCH = "ToolSearch";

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
  | {
      readonly allowed: false;
      /**
       * The real location of a path that leaves the worktree and breaks no
       * other rule: a coding worker may ask a person for it. Every other
       * denial (an unavailable tool, Git metadata, a link, a `~` path, an
       * unchecked call) stands.
       */
      readonly outsideAt?: string;
      readonly reason: string;
    }
  | {
      readonly allowed: true;
      readonly updatedInput?: Readonly<Record<string, unknown>>;
    };

/** Resolves symlinks; undefined when the path does not exist. */
export type Realpath = (path: string) => string | undefined;

/**
 * Whether a path lies in one of the read denials or holds one, every
 * denial located again at the call: `unresolved` when the Node cannot
 * locate either side.
 */
export type DenialReach = (
  path: string,
  denials: readonly string[],
) => "clear" | "denied" | "unresolved";

type GuardInput = {
  readonly access?: "read" | "write";
  /** Locates a call's path against the read denials by file identity; the guard also compares paths. */
  readonly denialReach?: DenialReach;
  /** The tool-name prefix of each registered MCP server the Session selected. */
  readonly mcpServerTools?: readonly string[];
  /** The worker MCP tools Maia injected, whatever the access; none otherwise. */
  readonly mcpTools?: readonly string[];
  /**
   * Paths no worker may read, as named and where they lie: the Node's
   * runtime directory and auth file. The guard refuses a call that reaches
   * one and asks no person.
   */
  readonly readDenials?: readonly string[];
  readonly realpath: Realpath;
  /** The Skills Maia injected; the Skill tool loads these and no other. */
  readonly skills?: readonly string[];
  readonly tool: string;
  readonly toolInput: unknown;
  /**
   * An edit target is a hard-linked file, or it or a folder on its way is a
   * link to nothing: either would let the edit land outside the worktree.
   */
  readonly unsafeLink?: boolean;
  readonly worktree: string;
};

const allowed: ToolDecision = { allowed: true };
const deny = (reason: string): ToolDecision => ({ allowed: false, reason });
const OUTSIDE_WORKTREE = "The path is outside the Session worktree.";
const NODE_PRIVATE = "The path belongs to the Maia Node; no Session reads it.";
const UNRESOLVED =
  "Maia cannot tell where the path lies, so no Session reaches it.";
const KERNEL_ROOT = "/sys";
const KERNEL_PRIVATE =
  "Files under /sys belong to the kernel; no Session edits them.";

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

/** A step up is a whole `..`: `<root>/..canary` still lies in the root. */
const within = (root: string, path: string): boolean => {
  const relation = relative(root, path);
  return (
    relation !== ".." &&
    !relation.startsWith(`..${sep}`) &&
    !isAbsolute(relation)
  );
};

/**
 * The real location of a path that may not exist yet: the nearest existing
 * ancestor resolved through its symlinks, then the missing tail.
 */
export const realLocation = (realpath: Realpath, path: string): string => {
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

const namesGitMetadata = (worktree: string, path: string): boolean =>
  relative(worktree, path)
    .split(/[/\\]/u)
    .some((segment) => segment.toLowerCase() === ".git");

/**
 * Git metadata stays Maia's: no edit may touch a `.git` entry, by any case
 * (the filesystem may ignore case) or through a link that leads to one.
 */
const touchesGitMetadata = (input: GuardInput, path: string): boolean => {
  const absolute = resolve(input.worktree, path);
  return (
    namesGitMetadata(input.worktree, absolute) ||
    namesGitMetadata(input.worktree, realLocation(input.realpath, absolute))
  );
};

/** A pattern read as a path: each backslash-escaped character as itself. */
const unescaped = (pattern: string): string =>
  pattern.replaceAll(/\\(.)/gu, "$1");

/** A pattern with no step up as a whole component, not absolute and not under `~`. */
const relativePattern = (pattern: string): boolean => {
  const path = unescaped(pattern);
  return (
    !isAbsolute(path) &&
    !path.startsWith("~") &&
    !path.split(/[/\\]/u).includes("..")
  );
};

/** Where any of `characters` falls in a pattern outside backslash escapes. */
const unescapedAt = (pattern: string, characters: string): readonly number[] =>
  Array.from({ length: pattern.length }, (_, index) => index).filter(
    (index) =>
      characters.includes(pattern.charAt(index)) &&
      (/\\*$/u.exec(pattern.slice(0, index))?.[0].length ?? 0) % 2 === 0,
  );

/** A pattern with its innermost brace group replaced by each alternative. */
const expandOnce = (pattern: string): readonly string[] => {
  const braces = unescapedAt(pattern, "{}");
  const opens = braces.filter((index) => pattern[index] === "{");
  const close = braces.find(
    (index) => pattern[index] === "}" && opens.some((open) => open < index),
  );
  const open = opens.findLast((index) => index < (close ?? -1));
  if (close === undefined || open === undefined) return [pattern];
  const inner = pattern.slice(open + 1, close);
  const commas = unescapedAt(inner, ",");
  return [-1, ...commas].map(
    (from, at) =>
      `${pattern.slice(0, open)}${inner.slice(from + 1, commas[at] ?? inner.length)}${pattern.slice(close + 1)}`,
  );
};

const MAXIMUM_ALTERNATIVES = 64;

/**
 * Every pattern a glob's braces may stand for, read the widest way: single
 * alternatives expand too, escaped braces and commas stay literal. Past the
 * bound, none.
 */
const braceAlternatives = (
  patterns: readonly string[],
): readonly string[] | undefined => {
  if (patterns.length > MAXIMUM_ALTERNATIVES) return undefined;
  const expanded = patterns.flatMap(expandOnce);
  return expanded.join("\0") === patterns.join("\0")
    ? patterns
    : braceAlternatives(expanded);
};

/** A glob, as written and in every brace alternative, stays relative to its search root. */
const safePattern = (pattern: unknown): boolean => {
  if (pattern === undefined) return true;
  if (typeof pattern !== "string") return false;
  const alternatives = braceAlternatives([pattern]);
  return (
    alternatives !== undefined &&
    [pattern, ...alternatives].every(relativePattern)
  );
};

const pathFor = (tool: string, toolInput: unknown): unknown => {
  if (tool === "NotebookEdit") return field(toolInput, "notebook_path");
  return tool === "Read" || EDIT_TOOLS.has(tool)
    ? field(toolInput, "file_path")
    : field(toolInput, "path");
};

/**
 * The paths an edit would pass through inside the worktree, outermost first:
 * the caller checks each for a link to nothing before the guard decides.
 */
export const editPathChain = (
  worktree: string,
  tool: string,
  toolInput: unknown,
): readonly string[] => {
  const path = EDIT_TOOLS.has(tool) ? pathFor(tool, toolInput) : undefined;
  if (typeof path !== "string" || path.length === 0) return [];
  const segments = relative(worktree, resolve(worktree, path)).split(sep);
  if (segments[0] === ".." || isAbsolute(segments.join(sep))) return [];
  return segments.map((_, index) =>
    resolve(worktree, ...segments.slice(0, index + 1)),
  );
};

/** Whether a path lies in a read denial, or a search from it would reach one. */
const reachesDenial = (input: GuardInput, path: string): boolean =>
  (input.readDenials ?? []).some(
    (denial) => within(denial, path) || within(path, denial),
  );

/**
 * Why the guard refuses a call's path, as named or where it lies: it
 * reaches a read denial, or the Node cannot locate it. The identity check
 * gets the path unnormalized, so it follows a link before a `..`.
 */
const denialReason = (input: GuardInput, path: unknown): string | undefined => {
  if (typeof path !== "string" || path.length === 0) return undefined;
  const lexical = resolve(input.worktree, path);
  if (
    reachesDenial(input, lexical) ||
    reachesDenial(input, realLocation(input.realpath, lexical))
  )
    return NODE_PRIVATE;
  const reach =
    input.denialReach?.(
      isAbsolute(path) ? path : `${input.worktree}${sep}${path}`,
      input.readDenials ?? [],
    ) ?? "clear";
  if (reach === "clear") return undefined;
  return reach === "denied" ? NODE_PRIVATE : UNRESOLVED;
};

/**
 * A path outside the worktree, named by its real location; a person may
 * allow it unless it reaches Git metadata, an edit under `/sys`, or starts
 * with `~`, which Claude expands itself.
 */
const outside = (input: GuardInput, path: unknown): ToolDecision => {
  if (typeof path !== "string" || path.length === 0 || path.startsWith("~"))
    return deny(OUTSIDE_WORKTREE);
  const lexical = resolve(input.worktree, path);
  const target = realLocation(input.realpath, lexical);
  if (
    EDIT_TOOLS.has(input.tool) &&
    (within(KERNEL_ROOT, lexical) || within(KERNEL_ROOT, target))
  )
    return deny(KERNEL_PRIVATE);
  return namesGitMetadata("/", lexical) || namesGitMetadata("/", target)
    ? deny(OUTSIDE_WORKTREE)
    : { allowed: false, outsideAt: target, reason: OUTSIDE_WORKTREE };
};

const guardReadTool = (input: GuardInput): ToolDecision => {
  if (
    input.tool === "Read" &&
    field(input.toolInput, "file_path") === undefined
  )
    return deny("Read needs a file path inside the worktree.");
  const path = pathFor(input.tool, input.toolInput);
  const denied = denialReason(input, path ?? input.worktree);
  if (denied !== undefined) return deny(denied);
  if (!insideWorktree(input, path)) return outside(input, path);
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
  if (input.unsafeLink === true) return deny(OUTSIDE_WORKTREE);
  const denied = denialReason(input, path);
  if (denied !== undefined) return deny(denied);
  if (!insideWorktree(input, path)) return outside(input, path);
  return touchesGitMetadata(input, path)
    ? deny("Git metadata belongs to Maia; edit the files, not .git.")
    : allowed;
};

/** Bash stays inside Claude's sandbox; the guard refuses a request to leave it. */
const guardBash = (input: GuardInput): ToolDecision =>
  field(input.toolInput, "dangerouslyDisableSandbox") === true
    ? deny("Commands run inside the Session sandbox, never outside it.")
    : allowed;

const guardSkill = (input: GuardInput): ToolDecision => {
  const skill = field(input.toolInput, "skill");
  return typeof skill === "string" && (input.skills ?? []).includes(skill)
    ? allowed
    : deny("Only the Skills Maia injected are available to a Maia worker.");
};

/**
 * Decides one tool call for Maia's worker profiles. A reading worker gets
 * Read, Grep and Glob; a coding worker also gets the editors and sandboxed
 * Bash, and the Skill tool for the Skills Maia injected; a worker with
 * Maia's MCP tools also gets tool search, and one with selected MCP
 * servers gets those servers' tools. Each path's real
 * location must stay inside the Session worktree.
 */
export const guardToolUse = (input: GuardInput): ToolDecision => {
  if (input.tool === "Skill") return guardSkill(input);
  const mcpTools = input.mcpTools ?? [];
  if (mcpTools.includes(input.tool)) return allowed;
  if (
    (input.mcpServerTools ?? []).some((prefix) => input.tool.startsWith(prefix))
  )
    return allowed;
  if (input.tool === TOOL_SEARCH && mcpTools.length > 0) return allowed;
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
