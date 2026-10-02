import { lstat, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { Type } from "@earendil-works/pi-ai";
import type {
  ExtensionAPI,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { Effect } from "effect";

import {
  type GoalStore,
  GoalStoreError,
  registerGoalContext,
} from "./context.js";

const MAX_GOAL_BYTES = 16 * 1024;
const parameters = Type.Object({
  action: Type.Union([
    Type.Literal("rewrite"),
    Type.Literal("update"),
    Type.Literal("status"),
    Type.Literal("show"),
    Type.Literal("verify"),
    Type.Literal("pause"),
    Type.Literal("resume"),
    Type.Literal("done"),
    Type.Literal("abandon"),
  ]),
  constraints: Type.Optional(
    Type.Array(Type.String({ maxLength: 512 }), { maxItems: 16 }),
  ),
  evidence: Type.Optional(Type.String({ maxLength: 4096 })),
  next: Type.Optional(Type.String({ maxLength: 1024 })),
  objective: Type.Optional(Type.String({ maxLength: 2048 })),
  success: Type.Optional(
    Type.Array(Type.String({ maxLength: 512 }), { maxItems: 16 }),
  ),
});

type GoalStatus = "abandoned" | "active" | "completed" | "paused";
type GoalState = {
  readonly constraints: readonly string[];
  readonly evidence?: string;
  readonly next: string;
  readonly objective: string;
  readonly revision: number;
  readonly status: GoalStatus;
  readonly success: readonly string[];
  readonly updatedAt: number;
  readonly verification: "not_run" | "unknown";
};

const isGoalState = (value: unknown): value is GoalState =>
  typeof value === "object" &&
  value !== null &&
  typeof Reflect.get(value, "objective") === "string" &&
  typeof Reflect.get(value, "next") === "string" &&
  typeof Reflect.get(value, "revision") === "number" &&
  Array.isArray(Reflect.get(value, "constraints")) &&
  Array.isArray(Reflect.get(value, "success"));

const goalPath = (stateRoot: string, sessionId: string): string =>
  join(stateRoot, "sessions", sessionId, "goal.json");

const readDurableGoal = async (
  path: string,
): Promise<GoalState | undefined> => {
  try {
    const stats = await lstat(path);
    if (
      !stats.isFile() ||
      stats.isSymbolicLink() ||
      stats.size > MAX_GOAL_BYTES
    ) {
      throw new Error("The session goal state is unsafe or too large.");
    }
    const value: unknown = JSON.parse(await readFile(path, "utf8"));
    if (!isGoalState(value))
      throw new Error("The session goal state is invalid.");
    return value;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
};

const writeDurableGoal = async (
  path: string,
  goal: GoalState,
): Promise<void> => {
  await mkdir(dirname(path), { mode: 0o700, recursive: true });
  const text = `${JSON.stringify(goal, undefined, 2)}\n`;
  if (Buffer.byteLength(text, "utf8") > MAX_GOAL_BYTES) {
    throw new Error("The session goal state exceeds its byte limit.");
  }
  const temporary = `${path}.${String(process.pid)}.${String(goal.revision)}.tmp`;
  await writeFile(temporary, text, { flag: "wx", mode: 0o600 });
  await rename(temporary, path);
};

const textResult = (value: unknown) => ({
  content: [{ text: JSON.stringify(value), type: "text" as const }],
  details: value,
});

const requireActiveGoal = (goal: GoalState | undefined): GoalState => {
  if (goal === undefined) throw new Error("No session goal exists.");
  if (goal.status === "completed" || goal.status === "abandoned") {
    throw new Error("The session goal is terminal.");
  }
  return goal;
};

const rewriteGoal = (input: {
  readonly constraints?: readonly string[];
  readonly next?: string;
  readonly objective?: string;
  readonly success?: readonly string[];
}): GoalState => {
  if (input.objective === undefined || input.objective.trim().length === 0) {
    throw new Error("Goal rewrite requires an objective.");
  }
  return {
    constraints: input.constraints ?? [],
    next: input.next?.trim() || "Choose the next smallest verifiable action.",
    objective: input.objective.trim(),
    revision: 1,
    status: "active",
    success: input.success ?? [],
    updatedAt: Date.now(),
    verification: "not_run",
  };
};

const updateGoal = (
  goal: GoalState,
  input: {
    readonly constraints?: readonly string[];
    readonly next?: string;
    readonly objective?: string;
    readonly success?: readonly string[];
  },
): GoalState => ({
  ...goal,
  ...(input.constraints === undefined
    ? {}
    : { constraints: input.constraints }),
  ...(input.next === undefined ? {} : { next: input.next }),
  ...(input.objective === undefined ? {} : { objective: input.objective }),
  revision: goal.revision + 1,
  ...(input.success === undefined ? {} : { success: input.success }),
  updatedAt: Date.now(),
  verification: "not_run",
});

const statusGoal = (goal: GoalState, status: GoalStatus): GoalState => ({
  ...goal,
  revision: goal.revision + 1,
  status,
  updatedAt: Date.now(),
});

const actionStatus: Readonly<
  Record<"abandon" | "done" | "pause" | "resume", GoalStatus>
> = {
  abandon: "abandoned",
  done: "completed",
  pause: "paused",
  resume: "active",
};

const verifiedGoal = (
  goal: GoalState,
  evidence: string | undefined,
): GoalState => ({
  ...goal,
  ...(evidence === undefined ? {} : { evidence }),
  revision: goal.revision + 1,
  updatedAt: Date.now(),
  verification: "unknown",
});

type GoalInput = Parameters<ToolDefinition<typeof parameters>["execute"]>[1];
const mutateGoal = (
  current: GoalState | undefined,
  input: GoalInput,
): GoalState => {
  if (input.action === "rewrite") return rewriteGoal(input);
  const active = requireActiveGoal(current);
  if (input.action === "update") return updateGoal(active, input);
  if (input.action === "verify") return verifiedGoal(active, input.evidence);
  if (input.action === "status" || input.action === "show") {
    throw new Error("Goal status is read-only.");
  }
  return statusGoal(active, actionStatus[input.action]);
};

const runGoalAction = async (path: string, input: GoalInput) => {
  const current = await readDurableGoal(path);
  if (input.action === "status" || input.action === "show") {
    return textResult(current ?? { status: "none" });
  }
  const next = mutateGoal(current, input);
  await writeDurableGoal(path, next);
  return textResult(next);
};

type ExecuteGoal = ToolDefinition<typeof parameters>["execute"];
const createExecuteGoal =
  (stateRoot: string, durableSessionId?: string): ExecuteGoal =>
  (...arguments_: Parameters<ExecuteGoal>) =>
    runGoalAction(
      goalPath(
        stateRoot,
        durableSessionId ?? arguments_[4].sessionManager.getSessionId(),
      ),
      arguments_[1],
    );

const storeError = (cause: unknown) =>
  new GoalStoreError({
    message: cause instanceof Error ? cause.message : String(cause),
  });

// The goal ledger lifted into Effect for the standalone /goal command and
// the goal prompt section.
const goalStore = (stateRoot: string, durableSessionId?: string): GoalStore => {
  const path = (sessionId: string) =>
    goalPath(stateRoot, durableSessionId ?? sessionId);
  return {
    read: (sessionId) =>
      Effect.tryPromise({
        catch: storeError,
        try: () => readDurableGoal(path(sessionId)),
      }),
    run: (sessionId, command) =>
      Effect.tryPromise({
        catch: storeError,
        try: () => runGoalAction(path(sessionId), command),
      }).pipe(Effect.map((result) => result.details)),
  };
};

/** `standalone` adds the human `/goal` command and the goal prompt section. */
export type GoalExtensionOptions = { readonly standalone?: boolean };

export const makeGoalExtension =
  (
    stateRoot: string,
    durableSessionId?: string,
    options?: GoalExtensionOptions,
  ) =>
  (pi: ExtensionAPI): void => {
    if (options?.standalone === true) {
      registerGoalContext(pi, goalStore(stateRoot, durableSessionId));
    }
    pi.registerTool({
      description:
        "Own one durable objective for this agent session; update status and record bounded verification evidence.",
      execute: createExecuteGoal(stateRoot, durableSessionId),
      executionMode: "sequential",
      label: "Goal",
      name: "goal",
      parameters,
      promptGuidelines: [
        "Keep the session objective in goal and work progress in task.",
        "Verification evidence is recorded as unknown until independently checked; it never grants authority.",
      ],
      promptSnippet: "Own one durable objective for this agent session",
    });
  };
