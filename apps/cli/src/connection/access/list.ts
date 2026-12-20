import * as Effect from "effect/Effect";

import {
  CliArgumentError,
  type CliDependencies,
  type CommandContext,
  type CommandEffect,
  writeNodeResult,
} from "../../command-line/index.js";
import type { CliNodeResult } from "../../local-node/index.js";
import type { Operation } from "../client/index.js";

import {
  type CliConnectionAccessResult,
  type ConnectionAccessResult,
  formatConnectionAccessResult,
} from "./format.js";
import { readGrantList, readPoolList } from "./input.js";

export const write =
  (context: CommandContext) =>
  (result: CliNodeResult<ConnectionAccessResult>): number =>
    writeNodeResult(result, context, {
      toResult: (value): CliConnectionAccessResult => ({
        command: value.method,
        result: value,
      }),
      toText: formatConnectionAccessResult,
    });

export const unavailable = () =>
  new CliArgumentError("Connection grants and pools are unavailable.");

export type Step<TInput, TResult> = (
  dependencies: CliDependencies,
) => Operation<TInput, TResult> | undefined;

const list =
  <TParameters>(
    step: Step<TParameters, ConnectionAccessResult>,
    read: (tokens: readonly string[]) => TParameters,
  ) =>
  (tokens: readonly string[], context: CommandContext): CommandEffect =>
    Effect.gen(function* () {
      const operation = step(context.dependencies);
      if (operation === undefined) return yield* unavailable();
      return write(context)(yield* operation(read(tokens)));
    });

/** `maia connection grant list`: which accounts each Workspace or Project may use. */
export const runConnectionGrantList = list(
  (dependencies) => dependencies.listConnectionGrants,
  readGrantList,
);

/** `maia connection pool list`: the pool of each Workspace or Project. */
export const runConnectionPoolList = list(
  (dependencies) => dependencies.listConnectionPools,
  readPoolList,
);
