import {
  makePortfolioService,
  unavailablePortfolioService,
} from "@maiaos/client-core/portfolio";
import {
  makePresentationLayer,
  PresentationError,
  unavailablePresentationLayer,
} from "@maiaos/client-core/presentation";
import { createLocalNodeClient } from "@maiaos/sdk";
import { invoke } from "@tauri-apps/api/core";
import { Effect } from "effect";

import { makeDesktopTerminalTransport } from "./desktop-terminal.ts";

export const createDesktopPortfolioService = () =>
  "__TAURI_INTERNALS__" in globalThis
    ? makePortfolioService(
        createLocalNodeClient(makeDesktopTerminalTransport(invoke)),
      )
    : unavailablePortfolioService;

export const createDesktopPresentationLayer = () =>
  "__TAURI_INTERNALS__" in globalThis
    ? makePresentationLayer({
        client: createLocalNodeClient(makeDesktopTerminalTransport(invoke)),
        identifier: Effect.try({
          catch: () => new PresentationError("unavailable"),
          try: () => `presentation_${globalThis.crypto.randomUUID()}`,
        }),
      })
    : unavailablePresentationLayer;
