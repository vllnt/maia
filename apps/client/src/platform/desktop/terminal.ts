import {
  makeTerminalClientService,
  type TerminalClientService,
} from "@maiaos/client-core/terminal";
import { unavailableTerminalClient } from "@maiaos/client-core/terminal-unavailable";
import { createLocalNodeClient, type MaiaTransport } from "@maiaos/sdk";
import {
  createShellTransport,
  type ShellInvoke,
  type ShellNodeTarget,
} from "@maiaos/sdk/shell";
import { invoke } from "@tauri-apps/api/core";

import { nextCompactId, runEffectSync } from "../runtime/index.ts";

export type DesktopTerminalPlatform = {
  readonly availability: "desktop-local" | "unavailable";
  readonly service: TerminalClientService;
};

/** The Desktop host's request commands: the SDK's shell contract. */
export type DesktopTerminalInvoke = ShellInvoke;

/**
 * The SDK's shell transport over the Desktop bridge; request IDs come from
 * the client's `IdGenerator`.
 */
export const makeDesktopTerminalTransport = (
  invokeNative: DesktopTerminalInvoke,
  target?: ShellNodeTarget,
): MaiaTransport =>
  createShellTransport(invokeNative, {
    newId: (prefix) => runEffectSync(nextCompactId(prefix)),
    ...(target === undefined ? {} : { target }),
  });

const tauriAvailable = (): boolean => "__TAURI_INTERNALS__" in globalThis;

export const createDesktopTerminalClient = (
  invokeNative: DesktopTerminalInvoke,
) => createLocalNodeClient(makeDesktopTerminalTransport(invokeNative));

export const createDesktopTerminalPlatform = (): DesktopTerminalPlatform =>
  tauriAvailable()
    ? {
        availability: "desktop-local",
        service: makeTerminalClientService(createDesktopTerminalClient(invoke)),
      }
    : { availability: "unavailable", service: unavailableTerminalClient };
