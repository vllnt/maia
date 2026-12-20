import type {
  Acknowledged,
  LiveTerminalControllerFence,
  OutcomeUnknownFor,
} from "../mutation/index.js";
import type { LiveTerminalExecutionCapability } from "../session/index.js";

type LiveTerminalControllerLeaseBase = {
  readonly capability: LiveTerminalExecutionCapability;
  readonly epoch: string;
  readonly expiresAt: string;
  readonly id: string;
  readonly revision: string;
  readonly terminalGeneration: number;
  readonly terminalId: string;
};

export type LiveTerminalControllerLease = LiveTerminalControllerLeaseBase &
  (
    | { readonly state: "active" }
    | { readonly state: "expired" | "released" | "revoked" }
  );

export type LiveTerminalControllerAcquireParameters = {
  readonly commandId: string;
  readonly controllerRequestId: string;
  readonly expectedTerminalRevision: string;
  readonly terminalGeneration: number;
  readonly terminalId: string;
};

type ControllerLeaseResult<
  TMethod extends
    | "terminal.controller.acquire"
    | "terminal.controller.release"
    | "terminal.controller.renew",
> =
  | Acknowledged<{
      readonly lease: LiveTerminalControllerLease;
      readonly method: TMethod;
    }>
  | OutcomeUnknownFor<TMethod>;

export type LiveTerminalControllerAcquireResult =
  ControllerLeaseResult<"terminal.controller.acquire">;

export type LiveTerminalControllerRenewParameters =
  LiveTerminalControllerFence & {
    readonly requestedLeaseDurationMs: number;
  };
export type LiveTerminalControllerRenewResult =
  ControllerLeaseResult<"terminal.controller.renew">;

export type LiveTerminalControllerReleaseParameters =
  LiveTerminalControllerFence;
export type LiveTerminalControllerReleaseResult =
  ControllerLeaseResult<"terminal.controller.release">;
