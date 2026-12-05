import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import {
  type OutputContext,
  writeNodeResult,
} from "../command-line/emit/index.js";
import type { CliArgumentError } from "../command-line/input/index.js";
import type { CliNodeEffect } from "../local-node/index.js";

import type { ProjectPageCliDependencies } from "./client.js";
import { readPageHistory, readPageList, readPageShow } from "./input.js";
import {
  formatProjectPageResult,
  type ProjectPageResult,
} from "./output/index.js";

/** What the Project page leaves need of the CLI's context, kept structural so this file stays out of the command-tree cycle. */
type CommandContext = OutputContext & {
  readonly dependencies: Partial<ProjectPageCliDependencies>;
};

type CommandEffect = Effect.Effect<
  number,
  CliArgumentError,
  SecureRandom.SecureRandom
>;

/** Reads the Node's answer and prints it: the SDK result with `--json`, text otherwise. */
const run = <TInput>(
  context: CommandContext,
  read: () => TInput,
  call: ((input: TInput) => CliNodeEffect<ProjectPageResult>) | undefined,
): CommandEffect =>
  Effect.gen(function* () {
    if (call === undefined)
      return yield* Effect.die(new Error("Missing Project page client."));
    const result = yield* call(read());
    return writeNodeResult(result, context, {
      toResult: (value) => ({ command: value.method, result: value }),
      toText: formatProjectPageResult,
    });
  });

/** `maia project page list --project <project-id> [--state <active|all>]`. */
export const runProjectPageList = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  run(
    context,
    () => readPageList(tokens),
    context.dependencies.listProjectPages,
  );

/** `maia project page show --project <project-id> [--page <page-id> | --slug <slug>]`. */
export const runProjectPageShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  run(
    context,
    () => readPageShow(tokens),
    context.dependencies.showProjectPage,
  );

/** `maia project page history read --project <project-id> [--page <page-id>] [--before <revision>] [--limit <1..50>]`. */
export const runProjectPageHistory = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  run(
    context,
    () => readPageHistory(tokens),
    context.dependencies.listProjectPageHistory,
  );
