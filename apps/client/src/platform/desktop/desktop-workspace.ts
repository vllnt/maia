import {
  makeWorkspaceScopeService,
  type WorkspaceScopeService,
} from "@maiaos/client-core/workspace-scope";
import { createLocalNodeClient } from "@maiaos/sdk";

import {
  type DesktopTerminalInvoke,
  makeDesktopTerminalTransport,
} from "./desktop-terminal.ts";

/** Keeps Workspace authority in the node through the bounded Desktop SDK transport. */
export const makeDesktopWorkspaceScopeService = (
  invokeNative: DesktopTerminalInvoke,
): WorkspaceScopeService =>
  makeWorkspaceScopeService(
    createLocalNodeClient(makeDesktopTerminalTransport(invokeNative)),
  );
