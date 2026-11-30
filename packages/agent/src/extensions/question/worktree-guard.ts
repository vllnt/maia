import { existsSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";

import type {
  ExtensionAPI,
  ToolCallEvent,
  ToolCallEventResult,
} from "@earendil-works/pi-coding-agent";

/** The tools a Node-run reading worker keeps: Pi's readers and the question. */
export const RPC_READING_TOOLS = [
  "find",
  "grep",
  "ls",
  "question",
  "read",
] as const;

const PATH_TOOLS: ReadonlySet<string> = new Set(["find", "grep", "ls", "read"]);

/** The real path of `path`, through its nearest existing folder. */
const realThroughExisting = (path: string): string => {
  if (existsSync(path)) return realpathSync.native(path);
  const parent = dirname(path);
  return parent === path
    ? path
    : resolve(realThroughExisting(parent), relative(parent, path));
};

/** Whether `path`, relative to `root`, stays inside `root` once links resolve. */
export const insideWorktree = (root: string, path: string): boolean => {
  const real = realThroughExisting(resolve(root, path));
  const within = relative(realThroughExisting(root), real);
  return within === "" || (!within.startsWith("..") && !isAbsolute(within));
};

const guard =
  (root: string) =>
  (event: ToolCallEvent): ToolCallEventResult | undefined => {
    if (!PATH_TOOLS.has(event.toolName)) return undefined;
    const path = Reflect.get(event.input, "path");
    if (path === undefined) return undefined;
    return typeof path === "string" && insideWorktree(root, path)
      ? undefined
      : { block: true, reason: "This worker reads inside its worktree only." };
  };

/** Keeps a Node-run reading worker's file tools inside its worktree. */
export const makeWorktreeGuardExtension =
  (root: string) =>
  (pi: ExtensionAPI): void => {
    pi.on("tool_call", guard(root));
  };
