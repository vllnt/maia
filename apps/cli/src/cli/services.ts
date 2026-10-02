import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import * as Effect from "effect/Effect";

import type { CliServices } from "../command-line/index.js";

/** Runs a command with the CLI's services: identifiers from Node's crypto. */
export const provideCliServices = <TValue, TError>(
  command: Effect.Effect<TValue, TError, CliServices>,
): Effect.Effect<TValue, TError> => Effect.provide(command, NodeCrypto.layer);
