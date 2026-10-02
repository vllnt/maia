import { CockpitError } from "@maiaos/client-core/cockpit";
import { createLocalNodeClient } from "@maiaos/sdk";
import { invoke } from "@tauri-apps/api/core";
import { Effect } from "effect";

import type { CockpitPlatform } from "../../features/cockpit";

import { createDesktopNodeStatusPlatform } from "./node-status";
import { createDesktopNodeChangesLayer } from "./observation";
import { makeDesktopSessionAttach } from "./session-attach";
import { makeDesktopTerminalTransport } from "./terminal";

/**
 * The cockpit over the reviewed Desktop bridge. Which methods pass, and
 * which open the native confirmation sheet, is the bridge's decision; this
 * adapter adds no command of its own.
 */
export const createDesktopCockpit = (): CockpitPlatform => {
  if (!("__TAURI_INTERNALS__" in globalThis))
    return { availability: "unavailable" };
  const status = createDesktopNodeStatusPlatform().service;
  return {
    attach: makeDesktopSessionAttach(invoke),
    availability: "desktop-local",
    changes: createDesktopNodeChangesLayer(),
    client: createLocalNodeClient(makeDesktopTerminalTransport(invoke)),
    instance: status.read().pipe(
      Effect.map((snapshot) => snapshot.instanceId),
      Effect.mapError(
        (error) =>
          new CockpitError({
            code: error.reason,
            message: "The Node status could not be read.",
            operation: "node.status",
            reason: error.reason === "denied" ? "denied" : "offline",
          }),
      ),
    ),
  };
};
