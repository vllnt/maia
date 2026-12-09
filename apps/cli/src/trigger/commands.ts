import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import {
  type OutputContext,
  writeNodeResult,
} from "../command-line/emit/index.js";
import type { CliArgumentError } from "../command-line/input/index.js";
import { type CliNodeResult, commandIdentifier } from "../local-node/index.js";

import type { TriggerCliDependencies } from "./client.js";
import {
  readTriggerCancel,
  readTriggerCreate,
  readTriggerList,
  readTriggerShow,
} from "./input.js";
import { formatTriggerResult, type TriggerResult } from "./output/index.js";

/** What the trigger leaves need of the CLI's context, kept structural so this file stays out of the command-tree cycle. */
type CommandContext = OutputContext & {
  readonly dependencies: Partial<TriggerCliDependencies>;
};

type CommandEffect = Effect.Effect<
  number,
  CliArgumentError,
  SecureRandom.SecureRandom
>;

const write =
  (context: CommandContext) =>
  (result: CliNodeResult<TriggerResult>): number =>
    writeNodeResult(result, context, {
      toResult: (value) => ({ command: value.method, result: value }),
      toText: formatTriggerResult,
    });

const unavailable = () => Effect.die(new Error("Missing trigger client."));

/** `maia trigger create <session-id> --source <session|time|pull_request> ...`. */
export const runTriggerCreate = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const create = context.dependencies.createTrigger;
    if (create === undefined) return yield* unavailable();
    const { commandId: given, ...input } = readTriggerCreate(tokens);
    const commandId = yield* commandIdentifier(given);
    return write(context)(yield* create({ commandId, ...input }));
  });

/** `maia trigger list [--session <session-id> | --project <project-id>] [--state <state>] [--limit <1..200>]`. */
export const runTriggerList = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const list = context.dependencies.listTriggers;
    if (list === undefined) return yield* unavailable();
    return write(context)(yield* list(readTriggerList(tokens)));
  });

/** `maia trigger show <trigger-id>`. */
export const runTriggerShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const show = context.dependencies.showTrigger;
    if (show === undefined) return yield* unavailable();
    return write(context)(yield* show(readTriggerShow(tokens)));
  });

/** `maia trigger cancel <trigger-id>... [--command-id <id>]`. */
export const runTriggerCancel = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const cancel = context.dependencies.cancelTriggers;
    if (cancel === undefined) return yield* unavailable();
    const { commandId: given, triggerIds } = readTriggerCancel(tokens);
    const commandId = yield* commandIdentifier(given);
    return write(context)(yield* cancel({ commandId, triggerIds }));
  });
