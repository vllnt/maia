import { lstat, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { Type } from "@earendil-works/pi-ai";
import type {
  ExtensionAPI,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { Effect } from "effect";

import {
  registerTasksContext,
  TaskLedgerError,
  type TaskLedgerReader,
} from "./context.js";

const MAX_LEDGER_BYTES = 1024 * 1024;
const taskStatus = Type.Union([
  Type.Literal("pending"),
  Type.Literal("in_progress"),
  Type.Literal("completed"),
]);
const parameters = Type.Object({
  action: Type.Union([
    Type.Literal("create"),
    Type.Literal("get"),
    Type.Literal("list"),
    Type.Literal("update"),
  ]),
  activeForm: Type.Optional(Type.String({ maxLength: 160 })),
  description: Type.Optional(Type.String({ maxLength: 4096 })),
  status: Type.Optional(taskStatus),
  subject: Type.Optional(Type.String({ maxLength: 240 })),
  taskId: Type.Optional(Type.String({ maxLength: 32 })),
});

type TaskStatus = "completed" | "in_progress" | "pending";
type Task = {
  readonly activeForm?: string;
  readonly blockedBy: readonly string[];
  readonly blocks: readonly string[];
  readonly createdAt: number;
  readonly description?: string;
  readonly id: string;
  readonly kind: "work";
  readonly revision: number;
  readonly status: TaskStatus;
  readonly subject: string;
  readonly updatedAt: number;
};
type Ledger = {
  readonly nextId: number;
  readonly protocolVersion: 2;
  readonly revision: number;
  readonly tasks: readonly Task[];
};

const emptyLedger = (): Ledger => ({
  nextId: 1,
  protocolVersion: 2,
  revision: 0,
  tasks: [],
});
const textResult = (value: unknown) => ({
  content: [{ text: JSON.stringify(value), type: "text" as const }],
  details: value,
});
const ledgerPath = (stateRoot: string, sessionId: string): string =>
  join(stateRoot, "sessions", sessionId, "tasks.json");

const parseLedger = (text: string): Ledger => {
  const value: unknown = JSON.parse(text);
  if (
    typeof value !== "object" ||
    value === null ||
    Reflect.get(value, "protocolVersion") !== 2 ||
    !Array.isArray(Reflect.get(value, "tasks")) ||
    typeof Reflect.get(value, "nextId") !== "number" ||
    typeof Reflect.get(value, "revision") !== "number"
  ) {
    throw new Error("The session task ledger is incompatible.");
  }
  return value as Ledger;
};

const readLedger = async (path: string): Promise<Ledger> => {
  try {
    const stats = await lstat(path);
    if (
      !stats.isFile() ||
      stats.isSymbolicLink() ||
      stats.size > MAX_LEDGER_BYTES
    ) {
      throw new Error("The session task ledger is unsafe or too large.");
    }
    return parseLedger(await readFile(path, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return emptyLedger();
    throw error;
  }
};

const writeLedger = async (path: string, ledger: Ledger): Promise<void> => {
  const directory = dirname(path);
  await mkdir(directory, { mode: 0o700, recursive: true });
  const temporary = `${path}.${String(process.pid)}.${String(ledger.revision)}.tmp`;
  const text = `${JSON.stringify(ledger, undefined, 2)}\n`;
  if (Buffer.byteLength(text, "utf8") > MAX_LEDGER_BYTES) {
    throw new Error("The session task ledger exceeds its byte limit.");
  }
  await writeFile(temporary, text, { flag: "wx", mode: 0o600 });
  await rename(temporary, path);
};

const requireTask = (ledger: Ledger, taskId: string | undefined): Task => {
  const task = ledger.tasks.find(({ id }) => id === taskId);
  if (task === undefined) throw new Error("The task does not exist.");
  return task;
};

type TaskInput = {
  readonly activeForm?: string;
  readonly description?: string;
  readonly status?: TaskStatus;
  readonly subject?: string;
  readonly taskId?: string;
};

const buildTask = (ledger: Ledger, input: TaskInput): Task => {
  if (input.subject === undefined || input.subject.trim().length === 0) {
    throw new Error("Task create requires a subject.");
  }
  const now = Date.now();
  return {
    ...(input.activeForm === undefined ? {} : { activeForm: input.activeForm }),
    blockedBy: [],
    blocks: [],
    createdAt: now,
    ...(input.description === undefined
      ? {}
      : { description: input.description }),
    id: String(ledger.nextId),
    kind: "work",
    revision: 1,
    status: "pending",
    subject: input.subject.trim(),
    updatedAt: now,
  };
};

const createTask = (
  ledger: Ledger,
  input: TaskInput,
): { readonly ledger: Ledger; readonly task: Task } => {
  const task = buildTask(ledger, input);
  return {
    ledger: {
      ...ledger,
      nextId: ledger.nextId + 1,
      revision: ledger.revision + 1,
      tasks: [...ledger.tasks, task],
    },
    task,
  };
};

const patchTask = (current: Task, input: TaskInput): Task => ({
  ...current,
  ...(input.activeForm === undefined ? {} : { activeForm: input.activeForm }),
  ...(input.description === undefined
    ? {}
    : { description: input.description }),
  revision: current.revision + 1,
  ...(input.status === undefined ? {} : { status: input.status }),
  ...(input.subject === undefined ? {} : { subject: input.subject }),
  updatedAt: Date.now(),
});

const updateTask = (
  ledger: Ledger,
  input: TaskInput,
): { readonly ledger: Ledger; readonly task: Task } => {
  const task = patchTask(requireTask(ledger, input.taskId), input);
  return {
    ledger: {
      ...ledger,
      revision: ledger.revision + 1,
      tasks: ledger.tasks.map((candidate) =>
        candidate.id === task.id ? task : candidate,
      ),
    },
    task,
  };
};

type ExecuteTask = ToolDefinition<typeof parameters>["execute"];
const createExecuteTask =
  (stateRoot: string, durableSessionId?: string): ExecuteTask =>
  async (...arguments_: Parameters<ExecuteTask>) => {
    const input = arguments_[1];
    const context = arguments_[4];
    const path = ledgerPath(
      stateRoot,
      durableSessionId ?? context.sessionManager.getSessionId(),
    );
    const ledger = await readLedger(path);
    if (input.action === "list") return textResult(ledger);
    if (input.action === "get") {
      return textResult(requireTask(ledger, input.taskId));
    }
    const mutation =
      input.action === "create"
        ? createTask(ledger, input)
        : updateTask(ledger, input);
    await writeLedger(path, mutation.ledger);
    return textResult(mutation.task);
  };

// The task ledger lifted into Effect for the standalone /tasks view and the
// task prompt section.
const ledgerReader =
  (stateRoot: string, durableSessionId?: string): TaskLedgerReader =>
  (sessionId) =>
    Effect.tryPromise({
      catch: (cause) =>
        new TaskLedgerError({
          message: cause instanceof Error ? cause.message : String(cause),
        }),
      try: () =>
        readLedger(ledgerPath(stateRoot, durableSessionId ?? sessionId)),
    }).pipe(Effect.map((ledger) => ledger.tasks));

/** `standalone` adds the human `/tasks` view and the task prompt section. */
export type TasksExtensionOptions = { readonly standalone?: boolean };

export const makeTasksExtension =
  (
    stateRoot: string,
    durableSessionId?: string,
    options?: TasksExtensionOptions,
  ) =>
  (pi: ExtensionAPI): void => {
    if (options?.standalone === true) {
      registerTasksContext(pi, ledgerReader(stateRoot, durableSessionId));
    }
    pi.registerTool({
      description:
        "Create, inspect, list, or update work on this agent session's durable task ledger.",
      execute: createExecuteTask(stateRoot, durableSessionId),
      executionMode: "sequential",
      label: "Task",
      name: "task",
      parameters,
      promptGuidelines: [
        "Use task for multi-turn work and keep progress in the session ledger.",
        "Task rows do not authorize Factory or swarm orchestration.",
      ],
      promptSnippet: "Track durable work for this agent session",
    });
  };
