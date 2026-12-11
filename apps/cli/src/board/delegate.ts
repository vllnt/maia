import {
  boardTaskDelegateConfirmParametersSchema,
  type BoardTaskDelegateConfirmResult,
  boardTaskDelegatePreviewParametersSchema,
  type BoardTaskDelegatePreviewResult,
} from "@maiaos/sdk";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import {
  fields,
  type NodeResultPresenter,
  type OutputContext,
  writeNodeResult,
} from "../command-line/emit/index.js";
import {
  CliArgumentError,
  type OptionSpec,
  type ParsedOptions,
  parseOptionsWith,
  readOptionalRevision,
  requirePositionals,
} from "../command-line/input/index.js";
import {
  confirmParameters,
  readTwoPhaseMode,
  runTwoPhase,
  TWO_PHASE_FLAGS,
} from "../command-line/two-phase/index.js";
import {
  changeAtRevision,
  type CliNodeEffect,
  commandIdentifier,
} from "../local-node/index.js";

import type { BoardCliDependencies } from "./client.js";

type Previewed = BoardTaskDelegatePreviewResult;
type Confirmed = BoardTaskDelegateConfirmResult;

type DelegateNode = Pick<
  BoardCliDependencies,
  "confirmDelegateBoardTask" | "previewDelegateBoardTask" | "showBoardTask"
>;

/** The part of the CLI's context the delegate leaf reads. */
type DelegateContext = OutputContext & {
  readonly dependencies: Partial<DelegateNode>;
};

const nodeOf = (context: DelegateContext): DelegateNode => {
  const { confirmDelegateBoardTask, previewDelegateBoardTask, showBoardTask } =
    context.dependencies;
  if (
    confirmDelegateBoardTask === undefined ||
    previewDelegateBoardTask === undefined ||
    showBoardTask === undefined
  )
    throw new CliArgumentError("Task delegation is unavailable.");
  return { confirmDelegateBoardTask, previewDelegateBoardTask, showBoardTask };
};

const OPTIONS: OptionSpec = {
  allowed: new Set([
    "--command-id",
    "--expected-revision",
    "--harness",
    "--model",
  ]),
  allowedFlags: new Set(TWO_PHASE_FLAGS),
  repeatable: new Set(),
};

const previewText = (preview: Previewed): string =>
  fields([
    ["Task", preview.taskId],
    ["Revision", preview.expectedRevision],
    ["Claim", "held by the new Session until it ends"],
    ["Goal", preview.goal.text.split("\n")[0] ?? ""],
    ["Done when", (preview.goal.dod ?? []).map(({ text }) => text).join("; ")],
    ["Harness", preview.executor ?? "the Node's default"],
    ["Command", preview.commandId],
    ["Valid until", preview.validUntil],
  ]);

const previewed: NodeResultPresenter<
  Previewed,
  {
    readonly command: "board.task.delegate.preview";
    readonly result: Previewed;
  }
> = {
  toResult: (value) => ({
    command: "board.task.delegate.preview",
    result: value,
  }),
  toText: ({ result }) => previewText(result),
};

const confirmed: NodeResultPresenter<
  Confirmed,
  {
    readonly command: "board.task.delegate.confirm";
    readonly result: Confirmed;
  }
> = {
  toResult: (value) => ({
    command: "board.task.delegate.confirm",
    result: value,
  }),
  toText: ({ result }) =>
    fields([
      ["Task", result.task.id],
      ["State", result.task.state],
      ["Session", result.sessionId],
      ["Revision", result.task.revision],
      ["Receipt", result.receipt.receiptId],
      ["Delivery", result.delivery],
    ]),
};

/** The preview's parameters at `expectedRevision`, checked as the Node checks them. */
const previewParameters = (
  parsed: ParsedOptions,
  commandId: string,
  expectedRevision: string,
) => {
  const { options, positionals } = parsed;
  const input = boardTaskDelegatePreviewParametersSchema.safeParse({
    commandId,
    executor: options.get("--harness"),
    expectedRevision,
    model: options.get("--model"),
    taskId: positionals[0],
  });
  if (!input.success)
    throw new CliArgumentError(
      "The harness or model is invalid; see 'maia session create --help' for the values a Session takes.",
    );
  return input.data;
};

/** The preview, at the revision the person named or else the task's current one. */
const previewDelegate = (
  node: DelegateNode,
  parsed: ParsedOptions,
): CliNodeEffect<Previewed> => {
  requirePositionals(parsed.positionals, 1);
  const [taskId = ""] = parsed.positionals;
  return Effect.flatMap(
    commandIdentifier(parsed.options.get("--command-id")),
    (commandId) =>
      changeAtRevision(readOptionalRevision(parsed.options), {
        change: (expectedRevision) =>
          Effect.suspend(() =>
            node.previewDelegateBoardTask(
              previewParameters(parsed, commandId, expectedRevision),
            ),
          ),
        read: () => node.showBoardTask({ taskId }),
        retry: `board tasks delegate ${taskId}`,
        revisionOf: ({ task }) => ({ ok: true, value: task.revision }),
      }),
  );
};

/** The two-phase mode; a piped preview carries everything, so it takes no other input. */
const readMode = (parsed: ParsedOptions, context: DelegateContext) => {
  const mode = readTwoPhaseMode(parsed.flags, context);
  if (
    mode === "confirm-stdin" &&
    (parsed.positionals.length > 0 || parsed.options.size > 0)
  )
    throw new CliArgumentError(
      "A piped preview carries its task, revision and command ID: give '--confirm-stdin' alone.",
    );
  return mode;
};

/**
 * `maia board tasks delegate <task-id>`: the Node previews the Session and
 * goal it would start, then a person confirms; the Node creates the Session
 * and claims the task for it. Without `--expected-revision` it reads the
 * task's revision before the preview.
 */
export const boardTasksDelegate = (
  tokens: readonly string[],
  context: DelegateContext,
): Effect.Effect<number, CliArgumentError, SecureRandom.SecureRandom> =>
  Effect.suspend(() => {
    const parsed = parseOptionsWith(tokens, OPTIONS);
    const mode = readMode(parsed, context);
    const node = nodeOf(context);
    return runTwoPhase({
      confirm: (preview) =>
        Effect.flatMap(
          confirmParameters(boardTaskDelegateConfirmParametersSchema, preview, [
            "claimBinding",
            "goal",
            "workspaceId",
          ]),
          node.confirmDelegateBoardTask,
        ),
      context,
      mode,
      preview: () => previewDelegate(node, parsed),
      prompt: {
        describe: previewText,
        question: "Start this Session and hand it the task?",
      },
      writeConfirm: (result) => writeNodeResult(result, context, confirmed),
      writePreview: (result) => writeNodeResult(result, context, previewed),
    });
  });
