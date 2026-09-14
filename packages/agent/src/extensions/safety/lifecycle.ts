import { homedir } from "node:os";

import type {
  ExtensionAPI,
  ToolCallEvent,
  ToolCallEventResult,
  UserBashEventResult,
} from "@earendil-works/pi-coding-agent";

import {
  type DestructiveOperation,
  type GuardReasonCode,
  inspectDestructiveCommand,
} from "./destructive-guard.js";

const BLOCK_EVENT = "maia-safety:blocked";

type CommandToolName = "bash" | "process" | "shell";

type CommandCandidate = {
  readonly command: string;
  readonly cwd: string;
  readonly toolName: CommandToolName;
};

const blockReason = (code: GuardReasonCode): string =>
  code === "PARSER_DEPTH_EXCEEDED"
    ? "Maia blocked a destructive command beyond its safe parser limit."
    : "Maia blocked recursive deletion of a protected system or home root.";

const recordValue = (input: unknown, key: string): unknown =>
  typeof input === "object" && input !== null
    ? Reflect.get(input, key)
    : undefined;

const commandCandidate = (
  event: ToolCallEvent,
  sessionCwd: string,
): CommandCandidate | undefined => {
  const toolName = event.toolName;
  if (toolName !== "bash" && toolName !== "shell" && toolName !== "process") {
    return undefined;
  }
  if (
    toolName === "process" &&
    recordValue(event.input, "action") !== "start"
  ) {
    return undefined;
  }
  const command = recordValue(event.input, "command");
  if (typeof command !== "string") return undefined;
  const requestedCwd = recordValue(event.input, "cwd");
  return {
    command,
    cwd: typeof requestedCwd === "string" ? requestedCwd : sessionCwd,
    toolName,
  };
};

const emitBlocked = (
  pi: ExtensionAPI,
  input: {
    readonly operation: DestructiveOperation;
    readonly reasonCode: GuardReasonCode;
    readonly toolName: CommandToolName;
  },
): void => {
  const payload = { ...input, protocolVersion: 1 };
  try {
    pi.appendEntry(BLOCK_EVENT, payload);
  } catch {
    // Session persistence is best effort; blocking remains fail closed.
  }
  try {
    pi.events.emit(BLOCK_EVENT, payload);
  } catch {
    // Observability is best effort; blocking remains fail closed.
  }
};

const inspectCandidate = (pi: ExtensionAPI, candidate: CommandCandidate) => {
  const decision = inspectDestructiveCommand({
    command: candidate.command,
    cwd: candidate.cwd,
    homeDir: homedir(),
    uid: process.getuid?.(),
  });
  if (decision.decision === "allow") return;
  emitBlocked(pi, {
    operation: decision.operation,
    reasonCode: decision.reasonCode,
    toolName: candidate.toolName,
  });
  return blockReason(decision.reasonCode);
};

const registerToolGuard = (pi: ExtensionAPI): void => {
  pi.on("tool_call", (event, context): ToolCallEventResult | undefined => {
    const candidate = commandCandidate(event, context.cwd);
    if (candidate === undefined) return undefined;
    const reason = inspectCandidate(pi, candidate);
    return reason === undefined ? undefined : { block: true, reason };
  });
};

const registerUserBashGuard = (pi: ExtensionAPI): void => {
  pi.on("user_bash", (event): undefined | UserBashEventResult => {
    const reason = inspectCandidate(pi, {
      command: event.command,
      cwd: event.cwd,
      toolName: "bash",
    });
    return reason === undefined
      ? undefined
      : {
          result: {
            cancelled: false,
            exitCode: 126,
            output: `${reason}\n`,
            truncated: false,
          },
        };
  });
};

export const registerSafetyGuard = (pi: ExtensionAPI): void => {
  registerToolGuard(pi);
  registerUserBashGuard(pi);
};
