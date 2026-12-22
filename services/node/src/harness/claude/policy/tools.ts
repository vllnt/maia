import type {
  PathLocation,
  ResolverPlatform,
} from "../../worker-folders/index.js";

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

export const EDIT_TOOLS = new Set(["Edit", "NotebookEdit", "Write"]);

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
