import { Effect } from "effect";

import {
  TerminalClientError,
  type TerminalClientOperation,
  type TerminalClientService,
} from "./terminal.js";

const unavailable = (operation: TerminalClientOperation) =>
  Effect.fail(
    new TerminalClientError({
      message: "A trusted local Maia Desktop transport is unavailable.",
      operation,
      reason: "offline",
    }),
  );

export const unavailableTerminalClient: TerminalClientService = {
  acquireController: () => unavailable("controller.acquire"),
  close: () => unavailable("close"),
  create: () => unavailable("create"),
  list: () => unavailable("list"),
  listEvents: () => unavailable("events.list"),
  read: () => unavailable("read"),
  releaseController: () => unavailable("controller.release"),
  requestController: () => unavailable("controller.request"),
  resize: () => unavailable("resize"),
  show: () => unavailable("show"),
  showControllerRequest: () => unavailable("controller.request.show"),
  signal: () => unavailable("signal"),
  write: () => unavailable("input.write"),
};
