import type {
  SessionCommandConfirmResult,
  SessionCommandListResult,
  SessionCommandPreviewResult,
  SessionCommandSendResult,
} from "@maiaos/protocol";
import type { Effect } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";

import {
  confirmCommand,
  listCommands,
  previewCommand,
  sendCommand,
} from "./confirm.js";
import type {
  CommandRequest,
  SessionCommandServices,
} from "./declared/index.js";

export const executeSessionCommandRequest = (
  services: SessionCommandServices,
  request: CommandRequest,
): Effect.Effect<
  | SessionCommandConfirmResult
  | SessionCommandListResult
  | SessionCommandPreviewResult
  | SessionCommandSendResult,
  NodeRuntimeError
> => {
  switch (request.method) {
    case "session.command.confirm":
      return confirmCommand(services, request.parameters);
    case "session.command.list":
      return listCommands(services, request.parameters);
    case "session.command.preview":
      return previewCommand(services, request.parameters);
    case "session.command.send":
      return sendCommand(services, request.parameters);
  }
};

export { confirmationOfSentCommand } from "./confirm.js";
export type { SessionCommandServices } from "./declared/index.js";
export type { GoalMirrorServices } from "./goal-mirror.js";
export { mirrorGoalCommands } from "./goal-mirror.js";
