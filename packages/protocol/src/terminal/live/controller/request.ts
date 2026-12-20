import type { Acknowledged, OutcomeUnknownFor } from "../mutation/index.js";
import type { LiveTerminalExecutionCapability } from "../session/index.js";

type LiveTerminalControllerRequestBase = {
  readonly capability: LiveTerminalExecutionCapability;
  readonly expiresAt: string;
  readonly id: string;
  readonly requestedAt: string;
  readonly terminalGeneration: number;
  readonly terminalId: string;
};

export type LiveTerminalControllerRequest = LiveTerminalControllerRequestBase &
  (
    | { readonly position: number; readonly state: "pending" }
    | {
        readonly reason: "expired" | "policy" | "queue_saturated";
        readonly state: "denied";
      }
    | { readonly state: "ready" }
  );

export type LiveTerminalControllerRequestParameters = {
  readonly commandId: string;
  readonly requestedLeaseDurationMs: number;
  readonly terminalGeneration: number;
  readonly terminalId: string;
};

export type LiveTerminalControllerRequestResult =
  | Acknowledged<{
      readonly controllerRequest: LiveTerminalControllerRequest;
      readonly method: "terminal.controller.request";
    }>
  | OutcomeUnknownFor<"terminal.controller.request">;

export type LiveTerminalControllerRequestShowParameters = {
  readonly controllerRequestId: string;
  readonly terminalGeneration: number;
  readonly terminalId: string;
};

export type LiveTerminalControllerRequestShowResult = {
  readonly controllerRequest: LiveTerminalControllerRequest;
  readonly method: "terminal.controller.request.show";
};
