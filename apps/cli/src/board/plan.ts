import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { MAX_BOARD_PLAN_JSON_BYTES, MAX_BOARD_PLAN_TASKS } from "@maiaos/sdk";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Predicate from "effect/Predicate";

import { type CliIo, decodeJsonText } from "../command-line/emit/index.js";
import { CliArgumentError } from "../command-line/input/index.js";

/**
 * How much of a plan the CLI reads before it refuses: 6 bytes for each byte of
 * the protocol's bound on a plan's tasks, since a character written as
 * `\uXXXX` takes 6, with the `{"tasks":}` around them. The protocol schema
 * then enforces the bound itself and names the limit a plan passes.
 */
const READ_LIMIT_BYTES = 6 * (MAX_BOARD_PLAN_JSON_BYTES + '{"tasks":}'.length);
/** `-` names standard input. */
const STDIN = "-";

const unreadable = () =>
  new CliArgumentError(
    "The plan must name a readable file, or - for standard input.",
  );

/** A regular UTF-8 file within the read limit; a usage error names no path. */
const readPlanFile = (path: string): Effect.Effect<string, CliArgumentError> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const info = yield* fs.stat(path);
    if (info.type !== "File") return yield* unreadable();
    if (Number(info.size) > READ_LIMIT_BYTES)
      return yield* new CliArgumentError(
        `The plan file must hold at most ${String(READ_LIMIT_BYTES)} bytes.`,
      );
    const bytes = yield* fs.readFile(path);
    return yield* Effect.try({
      catch: () => new CliArgumentError("The plan file must be UTF-8."),
      try: () => new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    });
  }).pipe(
    Effect.catchTag("PlatformError", () => Effect.fail(unreadable())),
    Effect.provide(NodeFileSystem.layer),
  );

const readPlanText = (
  source: string,
  stdin: CliIo["stdin"],
): Effect.Effect<string, CliArgumentError> => {
  if (source !== STDIN) return readPlanFile(source);
  if (stdin === undefined)
    return Effect.fail(new CliArgumentError("Standard input is unavailable."));
  return stdin({
    label: "board plan",
    maxBytes: READ_LIMIT_BYTES,
    maxChunks: 1024,
  });
};

/**
 * The tasks of a plan file, `{ "tasks": [...] }`, or of standard input for
 * `-`. The CLI checks the shape and the task count, so a file of thousands of
 * tasks never reaches the schema; the protocol schema checks each task
 * before the request leaves, and the Node checks the graph.
 */
export const readPlanTasks = (
  source: string,
  stdin: CliIo["stdin"],
): Effect.Effect<readonly unknown[], CliArgumentError> =>
  Effect.flatMap(readPlanText(source, stdin), (text) =>
    Effect.flatMap(
      decodeJsonText(
        text,
        () => new CliArgumentError("The plan must be one JSON document."),
      ),
      planTasks,
    ),
  );

const planTasks = (
  plan: unknown,
): Effect.Effect<readonly unknown[], CliArgumentError> => {
  if (
    !Predicate.isObject(plan) ||
    Object.keys(plan).length !== 1 ||
    !Predicate.hasProperty(plan, "tasks") ||
    !Array.isArray(plan.tasks)
  ) {
    return Effect.fail(
      new CliArgumentError('The plan must be { "tasks": [...] }.'),
    );
  }
  return plan.tasks.length <= MAX_BOARD_PLAN_TASKS
    ? Effect.succeed<readonly unknown[]>(plan.tasks)
    : Effect.fail(
        new CliArgumentError(
          `The plan must hold at most ${String(MAX_BOARD_PLAN_TASKS)} tasks.`,
        ),
      );
};
