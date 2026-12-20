import type {
  LiveTerminalExecutionCapability,
  LiveTerminalSession,
  LiveTerminalViewport,
} from "../session/index.js";

import type {
  Acknowledged,
  LiveTerminalRestartOutcomeUnknown,
  OutcomeUnknownFor,
} from "./receipt.js";

/** A listed program that runs instead of the shell, with argv items. */
export type LiveTerminalProgram = {
  readonly argv: readonly string[];
  readonly name: string;
};

export type LiveTerminalCreateParameters = LiveTerminalViewport & {
  readonly commandId: string;
  readonly expectedRevision: "0";
  readonly mode: "interactive";
  readonly program?: LiveTerminalProgram;
  readonly workspaceId: string;
};

export type LiveTerminalCreateResult =
  | Acknowledged<{
      readonly accepted: true;
      readonly delivery: "duplicate" | "new";
      readonly method: "terminal.create";
      readonly terminal: LiveTerminalSession;
    }>
  | OutcomeUnknownFor<"terminal.create">;

type LiveTerminalControllerFence = {
  readonly commandId: string;
  readonly controller: {
    readonly epoch: string;
    readonly expiresAt: string;
    readonly id: string;
    readonly revision: string;
    readonly terminalGeneration: number;
    readonly terminalId: string;
  };
  readonly expectedTerminalRevision: string;
  readonly terminalId: string;
};

export type LiveTerminalWriteParameters = LiveTerminalControllerFence & {
  readonly bytesBase64: string;
  readonly inputId: string;
  readonly inputSequence: number;
};

export type LiveTerminalWriteResult =
  | Acknowledged<{
      readonly acceptedBytes: number;
      readonly inputId: string;
      readonly inputSequence: number;
      readonly method: "terminal.input.write";
      readonly terminal: LiveTerminalSession;
    }>
  | OutcomeUnknownFor<"terminal.input.write">;

export type LiveTerminalResizeParameters = LiveTerminalControllerFence &
  LiveTerminalViewport;
export type LiveTerminalSignalParameters = LiveTerminalControllerFence & {
  readonly signal: "hangup" | "interrupt" | "terminate";
};
export type LiveTerminalCloseParameters = LiveTerminalControllerFence;
export type LiveTerminalRestartParameters = LiveTerminalControllerFence;
export type LiveTerminalControllerRenewParameters =
  LiveTerminalControllerFence & {
    readonly requestedLeaseDurationMs: number;
  };
export type LiveTerminalControllerReleaseParameters =
  LiveTerminalControllerFence;

type TerminalSessionMutationResult<
  TMethod extends
    | "terminal.session.close"
    | "terminal.session.resize"
    | "terminal.session.signal",
> =
  | Acknowledged<{
      readonly method: TMethod;
      readonly terminal: LiveTerminalSession;
    }>
  | OutcomeUnknownFor<TMethod>;

export type LiveTerminalResizeResult =
  TerminalSessionMutationResult<"terminal.session.resize">;
export type LiveTerminalSignalResult =
  TerminalSessionMutationResult<"terminal.session.signal">;
export type LiveTerminalCloseResult =
  TerminalSessionMutationResult<"terminal.session.close">;
export type LiveTerminalRestartResult =
  | Acknowledged<{
      readonly method: "terminal.session.restart";
      readonly terminal: LiveTerminalSession;
    }>
  | LiveTerminalRestartOutcomeUnknown;

export type LiveTerminalDeleteParameters = {
  readonly commandId: string;
  readonly expectedTerminalRevision: string;
  readonly terminalGeneration: number;
  readonly terminalId: string;
};

export type LiveTerminalDeleteResult =
  | Acknowledged<{
      readonly capability: LiveTerminalExecutionCapability;
      readonly deletedAt: string;
      readonly method: "terminal.session.delete";
      readonly terminalGeneration: number;
      readonly terminalId: string;
    }>
  | OutcomeUnknownFor<"terminal.session.delete">;
