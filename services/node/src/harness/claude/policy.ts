import { isAbsolute, relative, sep } from "node:path";

import { Predicate } from "effect";

import {
  locatePath,
  locationPath,
  locationWithin,
  type PathLocation,
  type ResolverPlatform,
} from "../worker-folders/index.js";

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

/** Whether the tool writes a file: an edit, a notebook edit or a write. */
export const isEditTool = (tool: string): boolean => EDIT_TOOLS.has(tool);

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

/**
 * Whether a located path lies in one of the read denials or holds one,
 * every denial located again at the call: `unresolved` when the Node
 * cannot locate a denial.
 */
export type DenialReach = (
  location: PathLocation,
  denials: readonly string[],
) => "clear" | "denied" | "unresolved";

/** Where Claude resolves a call's relative path, and how the guard locates paths. */
export type PathBase = {
  /** Claude's working folder at the call, as its hook reports it. */
  readonly cwd?: string;
  /** Where Claude started; the worktree when absent. */
  readonly launchDirectory?: string;
  /** The host's file system and platform, unless a test passes others. */
  readonly resolver?: ResolverPlatform;
  readonly worktree: string;
};

type GuardInput = PathBase & {
  readonly access?: "read" | "write";
  /** Locates a call's path against the read denials by file identity; the guard also compares paths. */
  readonly denialReach?: DenialReach;
  /** The edit's target is a file with another hard link, which shares its content with a path outside the worktree. */
  readonly hardLinked?: boolean;
  /** The tool-name prefix of each registered MCP server the Session selected. */
  readonly mcpServerTools?: readonly string[];
  /** The worker MCP tools Maia injected, whatever the access; none otherwise. */
  readonly mcpTools?: readonly string[];
  /** Where the call's path lies, when the caller located it already. */
  readonly place?: CallPlace;
  /**
   * Paths no worker may read, as named and where they lie: the Node's
   * runtime directory and auth file. The guard refuses a call that reaches
   * one and asks no person.
   */
  readonly readDenials?: readonly string[];
  /** The Skills Maia injected; the Skill tool loads these and no other. */
  readonly skills?: readonly string[];
  readonly tool: string;
  readonly toolInput: unknown;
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

const namesGitMetadata = (worktree: string, path: string): boolean =>
  relative(worktree, path)
    .split(/[/\\]/u)
    .some((segment) => segment.toLowerCase() === ".git");

/**
 * Where a call's path lies, located once: the path as Claude names it,
 * where it lies, whether Claude names it in the worktree and it lies there, and the
 * worktree's own location.
 */
export type ToolPlace = {
  /** The path as Claude opens it: unnormalized, so a link comes before a `..`. */
  readonly absolute: string;
  readonly at: string;
  /** Named in the worktree, its start folder or the folder a relative path starts from, and lies in the worktree. */
  readonly inside: boolean;
  readonly location: PathLocation;
  readonly worktree: string;
};

/**
 * The folder Claude resolves a relative path against: its working folder
 * when that lies in the worktree or is the launch folder, the launch folder
 * when the hook names none. Undefined otherwise, which refuses the path.
 */
const relativeBase = (
  input: PathBase,
  worktree: PathLocation,
): string | undefined => {
  const launch = input.launchDirectory ?? input.worktree;
  if (input.cwd === undefined || input.cwd === launch) return launch;
  const cwd = locatePath(input.cwd, input.resolver);
  return cwd !== undefined && locationWithin(worktree, cwd, input.resolver)
    ? input.cwd
    : undefined;
};

/**
 * Locates the worktree and a path once each, every link expanded before
 * the names after it, so `link/..` steps up from where the link leads. A
 * path named outside the worktree counts as outside wherever it leads.
 * Undefined when the Node cannot tell where either lies, or where a
 * relative path starts.
 */
const placeOf = (input: PathBase, path: string): ToolPlace | undefined => {
  const worktree = locatePath(input.worktree, input.resolver);
  if (worktree === undefined) return undefined;
  const base = isAbsolute(path) ? "" : relativeBase(input, worktree);
  if (base === undefined) return undefined;
  const absolute = base === "" ? path : `${base}${sep}${path}`;
  const location = locatePath(absolute, input.resolver);
  if (location === undefined) return undefined;
  const named = [input.worktree, input.launchDirectory, base].some(
    (root) => root !== undefined && root !== "" && within(root, absolute),
  );
  return {
    absolute,
    at: locationPath(location),
    inside: named && locationWithin(worktree, location, input.resolver),
    location,
    worktree: locationPath(worktree),
  };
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

/** A path the guard can place: a non-empty string not starting with `~`, which Claude expands itself. */
const placeable = (path: unknown): path is string =>
  typeof path === "string" && path.length > 0 && !path.startsWith("~");

/** Where a call's path lies, `none` when it names none the guard can place, `unresolved` when the Node cannot tell. */
export type CallPlace = "none" | "unresolved" | ToolPlace;

/** Locates a call's path once; a search without one starts at the worktree. */
export const placeCall = (
  input: PathBase,
  tool: string,
  toolInput: unknown,
): CallPlace => {
  const path =
    pathFor(tool, toolInput) ??
    (tool === "Read" || EDIT_TOOLS.has(tool) ? undefined : input.worktree);
  return placeable(path) ? (placeOf(input, path) ?? "unresolved") : "none";
};

/**
 * The file an edit lands on when it stays in the worktree: the caller
 * checks it for another hard link before the guard decides.
 */
export const editTarget = (
  tool: string,
  place: CallPlace,
): string | undefined =>
  EDIT_TOOLS.has(tool) && typeof place !== "string" && place.inside
    ? place.at
    : undefined;

/** Both spellings of a placed path: as Claude names it and where it lies. */
const spellings = (place: ToolPlace): readonly string[] => [
  place.absolute,
  place.at,
];

/** Whether a path lies in a read denial, or a search from it would reach one. */
const reachesDenial = (input: GuardInput, path: string): boolean =>
  (input.readDenials ?? []).some(
    (denial) => within(denial, path) || within(path, denial),
  );

/**
 * Why the guard refuses a placed path: either spelling reaches a read
 * denial, or the identity check finds it denied or cannot locate one.
 */
const denialReason = (
  input: GuardInput,
  place: ToolPlace,
): string | undefined => {
  if (spellings(place).some((path) => reachesDenial(input, path)))
    return NODE_PRIVATE;
  const reach =
    input.denialReach?.(place.location, input.readDenials ?? []) ?? "clear";
  if (reach === "clear") return undefined;
  return reach === "denied" ? NODE_PRIVATE : UNRESOLVED;
};

/**
 * A path outside the worktree, named by where it lies; a person may allow
 * it unless either spelling reaches Git metadata or an edit under `/sys`.
 */
const outside = (input: GuardInput, place: ToolPlace): ToolDecision => {
  if (
    EDIT_TOOLS.has(input.tool) &&
    spellings(place).some((path) => within(KERNEL_ROOT, path))
  )
    return deny(KERNEL_PRIVATE);
  return spellings(place).some((path) => namesGitMetadata("/", path))
    ? deny(OUTSIDE_WORKTREE)
    : { allowed: false, outsideAt: place.at, reason: OUTSIDE_WORKTREE };
};

/**
 * The checks on a call's path, from one location: the Node can locate it,
 * it reaches no read denial, an edit leads through no link to nothing, and
 * it lies in the worktree. The place when it passes, else the decision.
 */
const placed = (input: GuardInput): ToolDecision | ToolPlace => {
  const place = input.place ?? placeCall(input, input.tool, input.toolInput);
  if (place === "none") return deny(OUTSIDE_WORKTREE);
  if (place === "unresolved") return deny(UNRESOLVED);
  const denied = denialReason(input, place);
  if (denied !== undefined) return deny(denied);
  if (EDIT_TOOLS.has(input.tool) && place.location.linkToNothing)
    return deny(OUTSIDE_WORKTREE);
  return place.inside ? place : outside(input, place);
};

const guardReadTool = (input: GuardInput): ToolDecision => {
  if (
    input.tool === "Read" &&
    field(input.toolInput, "file_path") === undefined
  )
    return deny("Read needs a file path inside the worktree.");
  const place = placed(input);
  if ("allowed" in place) return place;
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

/** Git metadata stays Maia's: no edit lands in a `.git` entry, by any case or through a link. */
const guardEditTool = (input: GuardInput): ToolDecision => {
  const path = pathFor(input.tool, input.toolInput);
  if (typeof path !== "string" || path.length === 0)
    return deny(`${input.tool} needs a file path inside the worktree.`);
  if (input.hardLinked === true) return deny(OUTSIDE_WORKTREE);
  const place = placed(input);
  if ("allowed" in place) return place;
  return namesGitMetadata(input.worktree, place.absolute) ||
    namesGitMetadata(place.worktree, place.at)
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
