import type { LiveTerminalExecutionCapability } from "../session/index.js";

import type {
  LiveTerminalObserverEvent,
  LiveTerminalObserverSnapshot,
} from "./event.js";

export type LiveTerminalObserverAttachParameters = {
  readonly afterCursor?: string;
  readonly attachId: string;
  readonly commandId: string;
  readonly requestedLeaseDurationMs: number;
  readonly terminalId: string;
};

export type LiveTerminalObserverAttachResult = {
  readonly attachId: string;
  readonly capability: LiveTerminalExecutionCapability;
  readonly delivery: "duplicate" | "new";
  readonly expiresAt: string;
  readonly method: "terminal.observer.attach";
  readonly observerId: string;
  readonly renewal: "successful-check-renews";
  readonly snapshot: LiveTerminalObserverSnapshot;
  readonly terminalGeneration: number;
};

export type LiveTerminalObserverCheckParameters = {
  readonly afterCursor: string;
  readonly limit: number;
  readonly observerId: string;
  readonly terminalId: string;
  readonly waitMilliseconds: number;
};

export type LiveTerminalObserverCheckResult = {
  readonly capability: LiveTerminalExecutionCapability;
  readonly events: readonly LiveTerminalObserverEvent[];
  readonly headCursor: string;
  readonly leaseExpiresAt: string;
  readonly method: "terminal.observer.check";
  readonly observerId: string;
  readonly renewal: "successful-check-renewed";
  readonly terminalGeneration: number;
  readonly terminalId: string;
  readonly timedOut: boolean;
};

export type LiveTerminalObserverDetachParameters = {
  readonly observerId: string;
  readonly terminalId: string;
};

export type LiveTerminalObserverDetachResult = {
  readonly capability: LiveTerminalExecutionCapability;
  readonly detached: true;
  readonly method: "terminal.observer.detach";
  readonly observerId: string;
  readonly terminalGeneration: number;
  readonly terminalId: string;
};

export type LiveTerminalObserverResyncParameters = {
  readonly terminalId: string;
};

export type LiveTerminalObserverResyncResult = {
  readonly method: "terminal.observer.resync";
  readonly snapshot: LiveTerminalObserverSnapshot;
};
