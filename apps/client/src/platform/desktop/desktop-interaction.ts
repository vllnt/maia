import {
  InteractionError,
  makeInteractionLayer,
  unavailableInteractionLayer,
} from "@maiaos/client-core/interaction";
import { createLocalNodeClient } from "@maiaos/sdk";
import { invoke } from "@tauri-apps/api/core";
import { Effect } from "effect";

import { makeDesktopTerminalTransport } from "./desktop-terminal";

export const createDesktopInteractionLayer = () =>
  "__TAURI_INTERNALS__" in globalThis
    ? makeInteractionLayer({
        client: createLocalNodeClient(makeDesktopTerminalTransport(invoke)),
        identifier: Effect.try({
          catch: () => new InteractionError("unavailable"),
          try: () => `interaction_${globalThis.crypto.randomUUID()}`,
        }),
      })
    : unavailableInteractionLayer;
