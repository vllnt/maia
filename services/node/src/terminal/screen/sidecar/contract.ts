import type { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";

export const SCREEN_RPC_TIMEOUT_MS = 5000;
export const MAX_SCREEN_REQUEST_BYTES = 512 * 1024;
export const MAX_SCREEN_REPLY_BYTES = 768 * 1024;

export type ScreenSidecarOptions = {
  /** Explicit trusted source-checkout root for development builds. */
  readonly developmentRoot?: string;
  /** Packaged Node entry path; checks sibling `maia-screen-<platform>-<arch>[.exe]`. */
  readonly nodeExecutablePath?: string;
  /** Injected test resolver; returned paths still pass lstat/ancestor/mode checks. */
  readonly resolveBinary?: () => Effect.Effect<
    string | undefined,
    NodeRuntimeError
  >;
};

export type ScreenSidecarRequest =
  | {
      readonly cols: number;
      readonly id: string;
      readonly op: "open";
      readonly rows: number;
    }
  | {
      readonly cols: number;
      readonly id: string;
      readonly op: "resize";
      readonly rows: number;
    }
  | { readonly dataBase64: string; readonly id: string; readonly op: "feed" }
  | { readonly id: string; readonly op: "evict" }
  | { readonly id: string; readonly op: "snapshot" };

export type ScreenSidecarSnapshot = {
  readonly altScreen: boolean;
  readonly cols: number;
  readonly cursor: {
    readonly col: number;
    readonly row: number;
    readonly visible: boolean;
  };
  readonly rows: readonly string[];
  readonly rowsCount: number;
  readonly title: string;
};

export type ScreenSidecarHandle = {
  readonly close: Effect.Effect<void>;
  readonly send: (
    request: ScreenSidecarRequest,
  ) => Effect.Effect<ScreenSidecarSnapshot | undefined, NodeRuntimeError>;
};

export const unavailable = (message: string) =>
  makeNodeRuntimeError("command_not_implemented", message);
export const transport = (message: string, retryable = true) =>
  makeNodeRuntimeError("transport_failed", message, retryable);
