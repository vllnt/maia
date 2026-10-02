import { Type } from "@earendil-works/pi-ai";
import type {
  ExtensionAPI,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";

import { SessionProcessManager } from "./manager.js";

const MAX_COMMAND_LENGTH = 32 * 1024;
const MAX_INPUT_LENGTH = 64 * 1024;
const MAX_TIMEOUT_MS = 24 * 60 * 60 * 1000;
const parameters = Type.Object({
  action: Type.Union([
    Type.Literal("start"),
    Type.Literal("list"),
    Type.Literal("output"),
    Type.Literal("logs"),
    Type.Literal("stop"),
    Type.Literal("write"),
    Type.Literal("clear"),
  ]),
  command: Type.Optional(Type.String({ maxLength: MAX_COMMAND_LENGTH })),
  cwd: Type.Optional(Type.String({ maxLength: 4096 })),
  end: Type.Optional(Type.Boolean()),
  id: Type.Optional(Type.String({ maxLength: 80 })),
  input: Type.Optional(Type.String({ maxLength: MAX_INPUT_LENGTH })),
  name: Type.Optional(Type.String({ maxLength: 120 })),
  timeoutMs: Type.Optional(
    Type.Integer({ maximum: MAX_TIMEOUT_MS, minimum: 1 }),
  ),
});

type ProcessInput = Parameters<ToolDefinition<typeof parameters>["execute"]>[1];
const textResult = (value: unknown) => ({
  content: [{ text: JSON.stringify(value), type: "text" as const }],
  details: value,
});
const requireId = (input: ProcessInput): string => {
  if (input.id === undefined)
    throw new Error(`Process ${input.action} requires id.`);
  return input.id;
};

const runAction = async (
  manager: SessionProcessManager,
  input: ProcessInput,
  sessionCwd: string,
) => {
  if (input.action === "list") return manager.list();
  if (input.action === "start") {
    if (input.command === undefined || input.command.trim().length === 0) {
      throw new Error("Process start requires command.");
    }
    return manager.start({
      command: input.command,
      cwd: input.cwd ?? sessionCwd,
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
    });
  }
  const id = requireId(input);
  if (input.action === "output" || input.action === "logs") {
    return manager.get(id);
  }
  if (input.action === "stop") return manager.stop(id);
  if (input.action === "clear") {
    manager.clear(id);
    return { cleared: id };
  }
  return manager.write(id, input.input ?? "", input.end === true);
};

type ExecuteProcess = ToolDefinition<typeof parameters>["execute"];
const createExecute =
  (manager: SessionProcessManager): ExecuteProcess =>
  async (...arguments_: Parameters<ExecuteProcess>) =>
    textResult(await runAction(manager, arguments_[1], arguments_[4].cwd));

export function processExtension(pi: ExtensionAPI): void {
  const manager = new SessionProcessManager();
  pi.registerTool({
    description:
      "Start and supervise bounded session processes. Processes are session-owned, not durable services or swarm workers.",
    execute: createExecute(manager),
    executionMode: "sequential",
    label: "Process",
    name: "process",
    parameters,
    promptGuidelines: [
      "Use process only for background work owned by this agent session.",
      "Stop or clear session processes when work completes; use daemon only for explicitly durable services.",
    ],
    promptSnippet: "Supervise session-owned background processes",
  });
  pi.on("session_shutdown", async () => {
    await manager.shutdown();
  });
}
