import type {
  LiveTerminalControllerAcquireResult,
  LiveTerminalControllerReleaseResult,
  LiveTerminalControllerRenewResult,
  LiveTerminalControllerRequestResult,
  LiveTerminalControllerRequestShowResult,
} from "./controller/index.js";
import type {
  LiveTerminalCloseResult,
  LiveTerminalCreateResult,
  LiveTerminalDeleteResult,
  LiveTerminalResizeResult,
  LiveTerminalRestartResult,
  LiveTerminalSignalResult,
  LiveTerminalWriteResult,
} from "./mutation/index.js";
import type {
  LiveTerminalObserverAttachResult,
  LiveTerminalObserverCheckResult,
  LiveTerminalObserverDetachResult,
  LiveTerminalObserverResyncResult,
} from "./observer/index.js";
import type { LiveTerminalReconcileResult } from "./reconcile/index.js";

export type LiveTerminalResult =
  | LiveTerminalCloseResult
  | LiveTerminalControllerAcquireResult
  | LiveTerminalControllerReleaseResult
  | LiveTerminalControllerRenewResult
  | LiveTerminalControllerRequestResult
  | LiveTerminalControllerRequestShowResult
  | LiveTerminalCreateResult
  | LiveTerminalDeleteResult
  | LiveTerminalObserverAttachResult
  | LiveTerminalObserverCheckResult
  | LiveTerminalObserverDetachResult
  | LiveTerminalObserverResyncResult
  | LiveTerminalReconcileResult
  | LiveTerminalResizeResult
  | LiveTerminalRestartResult
  | LiveTerminalSignalResult
  | LiveTerminalWriteResult;
