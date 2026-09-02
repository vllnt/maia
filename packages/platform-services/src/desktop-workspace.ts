import {
  makeWorkspaceScopeService,
  type WorkspaceScopeService,
} from "@maiaos/client-core/workspace-scope";
import { createLocalNodeClient } from "@maiaos/sdk";

import {
  type DesktopTerminalInvoke,
  makeDesktopTerminalTransport,
} from "./desktop-terminal.js";

/**
 * Reuses the bounded, cancellable Desktop SDK transport. Workspace authority
 * therefore remains in the node and no second native request path is added.
 */
export const makeDesktopWorkspaceScopeService = (
  invokeNative: DesktopTerminalInvoke,
): WorkspaceScopeService =>
  makeWorkspaceScopeService(
    createLocalNodeClient(makeDesktopTerminalTransport(invokeNative)),
  );
