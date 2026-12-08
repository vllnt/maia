import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import {
  type OutputContext,
  writeNodeResult,
} from "../command-line/emit/index.js";
import type { CliArgumentError } from "../command-line/input/index.js";
import { type CliNodeEffect, commandIdentifier } from "../local-node/index.js";
import { readTextInput } from "../text-input/index.js";

import type {
  ProjectPageCliDependencies,
  ProjectPageWriteInput,
} from "./client.js";
import {
  readPageHistory,
  readPageList,
  readPageShow,
  readPageWrite,
  readPageWriteParameters,
} from "./input.js";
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

type WriteName =
  | "archiveProjectPage"
  | "createProjectPage"
  | "moveProjectPage"
  | "patchProjectPage"
  | "restoreProjectPage";

/**
 * A write: the file or standard input holds the operation's parameters, and
 * the CLI adds the Project and a command ID (`--command-id` to retry one).
 */
const runWrite = (
  tokens: readonly string[],
  context: CommandContext,
  name: WriteName,
): CommandEffect =>
  Effect.gen(function* () {
    const { commandId: named, file, projectId } = readPageWrite(tokens);
    const text = yield* readTextInput(file, context.io, "page change");
    const parameters = yield* readPageWriteParameters(text);
    const commandId = yield* commandIdentifier(named);
    const input: ProjectPageWriteInput = {
      ...parameters,
      commandId,
      projectId,
    };
    return yield* run(context, () => input, context.dependencies[name]);
  });

/** `maia project page create --project <project-id> [--file <path>] [--command-id <id>]`: `{ slug, title, purpose, blocks? }`. */
export const runProjectPageCreate = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => runWrite(tokens, context, "createProjectPage");

/** `maia project page patch --project <project-id> [--file <path>] [--command-id <id>]`: `{ pageId, ops, expectedStructureRevision? }`. */
export const runProjectPagePatch = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => runWrite(tokens, context, "patchProjectPage");

/** `maia project page move --project <project-id> [--file <path>] [--command-id <id>]`: `{ pageId, before | after }`. */
export const runProjectPageMove = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => runWrite(tokens, context, "moveProjectPage");

/** `maia project page archive --project <project-id> [--file <path>] [--command-id <id>]`: `{ pageId, expectedRevision }`. */
export const runProjectPageArchive = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => runWrite(tokens, context, "archiveProjectPage");

/** `maia project page restore --project <project-id> [--file <path>] [--command-id <id>]`: `{ pageId, expectedRevision, toRevision }`. */
export const runProjectPageRestore = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => runWrite(tokens, context, "restoreProjectPage");
