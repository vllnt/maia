import {
  makeInteractionLayer,
  unavailableInteractionLayer,
} from "@maiaos/client-core/interaction";
import { createLocalNodeClient } from "@maiaos/sdk";
import { invoke } from "@tauri-apps/api/core";
import { Effect } from "effect";

import { nextUuid } from "../runtime";

import { makeDesktopTerminalTransport } from "./terminal";

export const createDesktopInteractionLayer = () =>
  "__TAURI_INTERNALS__" in globalThis
    ? makeInteractionLayer({
        client: createLocalNodeClient(makeDesktopTerminalTransport(invoke)),
        identifier: Effect.map(nextUuid, (uuid) => `interaction_${uuid}`),
      })
    : unavailableInteractionLayer;
