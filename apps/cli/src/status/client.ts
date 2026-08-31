import type {
  LocalNodeStatusResult,
  MonitorBootstrapCreateResult,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  type CliNodeResult,
  connectCliLocalNode,
  runNodeClientOperation,
} from "../local-node/client.js";

class CliStatusError extends Error {
  public readonly _tag = "CliStatusError";
}

const statusEffect = Effect.fn("Cli.status")(function* (): Effect.fn.Return<
  LocalNodeStatusResult,
  CliStatusError
> {
  const connection = yield* Effect.tryPromise({
    catch: () => new CliStatusError("Local Maia node unavailable."),
    try: (signal) => connectCliLocalNode(signal),
  });
  return connection.status;
});

export const readLocalNodeStatus = (): Promise<LocalNodeStatusResult> =>
  Effect.runPromise(statusEffect());

export const createMonitorBootstrap = (): Promise<
  CliNodeResult<MonitorBootstrapCreateResult>
> =>
  runNodeClientOperation((client, options) =>
    client.createMonitorBootstrap(options),
  );
