import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import {
  type OutputContext,
  writeNodeResult,
} from "../command-line/emit/index.js";
import type { CliArgumentError } from "../command-line/input/index.js";
import type { CliNodeEffect } from "../local-node/index.js";

import type { BoardCliDependencies } from "./client.js";
import {
  type BoardRead,
  createsFromThread,
  readAssign,
  readClaim,
  readComplete,
  readCreate,
  readFail,
  readList,
  readNeedsReplace,
  readPathRead,
  readPlan,
  readPost,
  readPromote,
  readRelease,
  readRenew,
  readReply,
  readShow,
  readTaskChange,
  readThreadShow,
  readUpdate,
} from "./input.js";
import {
  type BoardCliResult,
  boardRefusalHint,
  formatBoardResult,
  type MessageLeaf,
  messageRefusalHint,
  type TaskLeaf,
} from "./output/index.js";

/** What the board leaves need of the CLI's context, kept structural so this file stays out of the command-tree cycle. */
type CommandContext = OutputContext & {
  readonly dependencies: Partial<BoardCliDependencies>;
};

type CommandEffect = Effect.Effect<
  number,
  CliArgumentError,
  SecureRandom.SecureRandom
>;

const stringField = (input: object, key: string): string | undefined => {
  const value: unknown = Reflect.get(input, key);
  return typeof value === "string" ? value : undefined;
};

type Hint = (code: string, parameters: object) => string;

/** One leaf: its parsed input to one SDK operation, `as` echoed for a task read, a refusal with its reason and next step. */
const runWith =
  (hint: Hint) =>
  <TInput extends object>(
    operation: ((input: TInput) => CliNodeEffect<BoardCliResult>) | undefined,
    input: Effect.Effect<
      BoardRead<TInput>,
      CliArgumentError,
      SecureRandom.SecureRandom
    >,
    context: CommandContext,
  ): CommandEffect => {
    if (operation === undefined)
      return Effect.die(new Error("Missing board client."));
    return input.pipe(
      Effect.flatMap(({ as, parameters }) =>
        Effect.map(operation(parameters), (result) =>
          writeNodeResult(result, context, {
            refusalHint: (error) => hint(error.code, parameters),
            toResult: (value) => ({
              ...(as === undefined ? {} : { as }),
              command: value.method,
              result: value,
            }),
            toText: formatBoardResult,
          }),
        ),
      ),
    );
  };

/** A promoted thread's id is the task's id; `leaf` names the next step of a leaf whose missing resource is not the task. */
const runTask = (leaf?: TaskLeaf) =>
  runWith((code, parameters) =>
    boardRefusalHint(
      code,
      {
        commandId: stringField(parameters, "commandId"),
        taskId:
          stringField(parameters, "taskId") ??
          stringField(parameters, "threadId"),
        ...(leaf === "promote"
          ? { workspaceId: stringField(parameters, "workspaceId") }
          : {}),
      },
      leaf,
    ),
  );
const run = runTask();

/** A message leaf names its refusals itself: every code gets a reason, and some a next step. */
const runMessage = (leaf: MessageLeaf) =>
  runWith((code, parameters) => messageRefusalHint(leaf, code, parameters));

/** A change sends `--as` to the Node itself, so the CLI echoes nothing beside it. */
const change = <TInput extends object>(
  input: Effect.Effect<TInput, CliArgumentError, SecureRandom.SecureRandom>,
): Effect.Effect<
  BoardRead<TInput>,
  CliArgumentError,
  SecureRandom.SecureRandom
> => Effect.map(input, (parameters) => ({ parameters }));

/**
 * `maia board tasks create --workspace <workspace-id> --path <path> --text <text>`,
 * or `maia board tasks create <thread-id> --workspace <workspace-id>`, which
 * turns that thread into a task: a positional names a thread, and the text
 * form alone takes `--path` and `--text`.
 */
export const boardTasksCreate = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  createsFromThread(tokens)
    ? runTask("promote")(
        context.dependencies.promoteBoardThread,
        change(readPromote(tokens)),
        context,
      )
    : run(
        context.dependencies.createBoardTask,
        change(readCreate(tokens)),
        context,
      );

/** `maia board tasks update <task-id> [--text|--label|--path|--priority|--state ...] --expected-revision <revision>`. */
export const boardTasksUpdate = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  run(
    context.dependencies.updateBoardTask,
    change(readUpdate(tokens)),
    context,
  );

/** `maia board tasks assign <task-id> (--for <agent-id> | --person <principal-id> | --pool) --expected-revision <revision>`. */
export const boardTasksAssign = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  runTask("assign")(
    context.dependencies.assignBoardTask,
    change(readAssign(tokens)),
    context,
  );

/** `maia board tasks needs <task-id> (<other-id>... | --none) --expected-revision <revision>`. */
export const boardTasksNeeds = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  run(
    context.dependencies.replaceBoardTaskNeeds,
    change(readNeedsReplace(tokens)),
    context,
  );

/** `maia board tasks plan <file.json | -> --workspace <workspace-id>`. */
export const boardTasksPlan = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  run(
    context.dependencies.planBoardTasks,
    change(readPlan(tokens, context.io.stdin)),
    context,
  );

/** `maia board tasks claim (<task-id> --expected-revision <revision> | --workspace <workspace-id> --path <path>)`. */
export const boardTasksClaim = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  run(context.dependencies.claimBoardTask, change(readClaim(tokens)), context);

/** `maia board tasks renew <task-id> --claim-token-stdin --expected-revision <revision>`. */
export const boardTasksRenew = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  run(
    context.dependencies.renewBoardTask,
    change(readRenew(tokens, context.io.stdin)),
    context,
  );

/** `maia board tasks release <task-id> --claim-token-stdin --expected-revision <revision>`. */
export const boardTasksRelease = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  run(
    context.dependencies.releaseBoardTask,
    change(readRelease(tokens, context.io.stdin)),
    context,
  );

/** `maia board tasks complete <task-id> --claim-token-stdin --expected-revision <revision>`. */
export const boardTasksComplete = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  run(
    context.dependencies.completeBoardTask,
    change(readComplete(tokens, context.io.stdin)),
    context,
  );

/** `maia board tasks fail <task-id> --claim-token-stdin --expected-revision <revision> --reason <text>`. */
export const boardTasksFail = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  run(
    context.dependencies.failBoardTask,
    change(readFail(tokens, context.io.stdin)),
    context,
  );

/** `maia board tasks cancel <task-id> --expected-revision <revision>`. */
export const boardTasksCancel = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  run(
    context.dependencies.cancelBoardTask,
    change(readTaskChange(tokens)),
    context,
  );

/** `maia board tasks reopen <task-id> --expected-revision <revision>`. */
export const boardTasksReopen = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  run(
    context.dependencies.reopenBoardTask,
    change(readTaskChange(tokens)),
    context,
  );

/** `maia board tasks list --workspace <workspace-id>`. */
export const boardTasksList = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  run(context.dependencies.listBoardTasks, readList(tokens), context);

/** `maia board tasks show <task-id>`. */
export const boardTasksShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  run(context.dependencies.showBoardTask, readShow(tokens), context);

/** `maia board post <path> <text> --workspace <workspace-id>`. */
export const boardPost = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  runMessage("post")(
    context.dependencies.postBoardMessage,
    change(readPost(tokens)),
    context,
  );

/** `maia board reply <thread-id> <text>`. */
export const boardReply = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  runMessage("reply")(
    context.dependencies.replyToBoardMessage,
    change(readReply(tokens)),
    context,
  );

/** `maia board read <path> --workspace <workspace-id>`. */
export const boardRead = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  runMessage("read")(
    context.dependencies.readBoardPath,
    change(readPathRead(tokens)),
    context,
  );

/** `maia board show <thread-id>`. */
export const boardShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  runMessage("show")(
    context.dependencies.showBoardThread,
    change(readThreadShow(tokens)),
    context,
  );
