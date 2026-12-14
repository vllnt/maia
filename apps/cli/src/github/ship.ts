import {
  type LocalNodeClient,
  prMergeConfirmParametersSchema,
  sessionGitShipConfirmParametersSchema,
  type SessionGitShipConfirmResult,
  type SessionGitShipPreviewResult,
} from "@maiaos/sdk";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import {
  type CliSuccessResult,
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
  requirePositionals,
} from "../command-line/input/index.js";
import {
  confirmParameters,
  readTwoPhaseMode,
  runTwoPhase,
  TWO_PHASE_FLAGS,
} from "../command-line/two-phase/index.js";
import {
  type CliNodeEffect,
  type CliNodeResult,
  commandIdentifier,
} from "../local-node/index.js";

import type { GithubCliDependencies } from "./client.js";

type ShipPreview = SessionGitShipPreviewResult;
type Shipped = SessionGitShipConfirmResult;
type ShipNode = Pick<
  GithubCliDependencies,
  "confirmSessionGitShip" | "previewSessionGitShip"
>;
type MergeNode = Pick<
  GithubCliDependencies,
  "confirmPullRequestMerge" | "previewPullRequestMerge"
>;
type MergePreview = Awaited<
  ReturnType<LocalNodeClient["previewPullRequestMerge"]>
>;
type Merged = Awaited<ReturnType<LocalNodeClient["confirmPullRequestMerge"]>>;
type MergeMethod = MergePreview["mergeMethod"];

/** The part of the CLI's context these leaves read: where they write and the Node they call. */
export type ShipContext = OutputContext & {
  readonly dependencies: Partial<MergeNode & ShipNode>;
};

const SHIP_OPTIONS: OptionSpec = {
  allowed: new Set(["--body", "--command-id", "--commit-message", "--title"]),
  allowedFlags: new Set([...TWO_PHASE_FLAGS, "--draft"]),
  repeatable: new Set(),
};

const MERGE_OPTIONS: OptionSpec = {
  allowed: new Set(["--command-id", "--method", "--number", "--repository"]),
  allowedFlags: new Set(TWO_PHASE_FLAGS),
  repeatable: new Set(),
};

const MERGE_METHODS: ReadonlySet<string> = new Set([
  "merge",
  "rebase",
  "squash",
]);

const PULL_URL =
  /^https:\/\/github\.com\/([^/\s]+\/[^/\s]+)\/pull\/([1-9]\d{0,9})\/?$/u;

const shipNodeOf = (context: ShipContext): ShipNode => {
  const { confirmSessionGitShip, previewSessionGitShip } = context.dependencies;
  if (
    confirmSessionGitShip === undefined ||
    previewSessionGitShip === undefined
  )
    throw new CliArgumentError("Session ship is unavailable.");
  return { confirmSessionGitShip, previewSessionGitShip };
};

/** A piped preview carries everything its confirmation needs, so it takes no other input. */
const readMode = (parsed: ParsedOptions, context: ShipContext) => {
  const mode = readTwoPhaseMode(parsed.flags, context);
  const other = [...parsed.flags].some(
    (flag) => !TWO_PHASE_FLAGS.includes(flag),
  );
  if (
    mode === "confirm-stdin" &&
    (parsed.positionals.length > 0 || parsed.options.size > 0 || other)
  )
    throw new CliArgumentError(
      "A piped preview carries everything its confirmation needs: give '--confirm-stdin' alone.",
    );
  return mode;
};

/** The edits a person made; the Node fills each one they left out. */
const shipEdits = ({ flags, options }: ParsedOptions) => {
  const body = options.get("--body");
  const message = options.get("--commit-message");
  const title = options.get("--title");
  return {
    ...(body === undefined ? {} : { body }),
    ...(flags.has("--draft") ? { draft: true } : {}),
    ...(message === undefined ? {} : { message }),
    ...(title === undefined ? {} : { title }),
  };
};

const previewShip = (
  node: ShipNode,
  parsed: ParsedOptions,
): CliNodeEffect<ShipPreview> => {
  requirePositionals(parsed.positionals, 1);
  return Effect.flatMap(
    commandIdentifier(parsed.options.get("--command-id")),
    (commandId) =>
      node.previewSessionGitShip({
        ...shipEdits(parsed),
        commandId,
        sessionId: parsed.positionals[0] ?? "",
      }),
  );
};

/** A field holds one line: the count and changes, then each file; `--json` keeps the full list. */
const filesText = (preview: ShipPreview): string =>
  preview.files.length === 0
    ? "none"
    : `${String(preview.totalFiles)} (+${String(preview.insertions)} -${String(preview.deletions)}): ${preview.files.map(({ path, status }) => `${status} ${path}`).join(", ")}`;

/** The first line of a text; a person reads the whole text in `--json`. */
const firstLine = (text: string): string => text.split("\n", 1)[0] ?? "";

const pullText = ({ pullRequest }: ShipPreview): string =>
  pullRequest.action === "create"
    ? `open a new one into ${pullRequest.base}`
    : `update #${String(pullRequest.number)} ${pullRequest.url ?? ""}`.trim();

/** What a person reads before confirming; the proof stays out of human text and in `--json`, for the confirmation. */
const shipText = (preview: ShipPreview): string =>
  fields([
    ["Session", preview.sessionId],
    ["Branch", preview.branch],
    ["Files", filesText(preview)],
    [
      "Commit",
      preview.commit === undefined
        ? "none: nothing to commit"
        : firstLine(preview.commit.message),
    ],
    [
      "Author",
      preview.commit === undefined
        ? undefined
        : `${preview.commit.author.name} <${preview.commit.author.email}>`,
    ],
    [
      "Push",
      `${String(preview.push.commits)} commit(s) to ${preview.push.repository} ${preview.push.branch}`,
    ],
    ["Pull request", pullText(preview)],
    ["Title", preview.title],
    ["Body", preview.body.length === 0 ? "empty" : firstLine(preview.body)],
    ["Draft", preview.draft ? "yes" : "no"],
    ["Command", preview.commandId],
    ["Valid until", preview.validUntil],
  ]);

const shippedText = (shipped: Shipped): string =>
  fields([
    ["Session", shipped.sessionId],
    ["Branch", shipped.branch],
    ["Revision", shipped.revision],
    ["Committed", shipped.committed ? "yes" : "no"],
    [
      "Pull request",
      `${shipped.pullRequest.action} #${String(shipped.pullRequest.number)} ${shipped.pullRequest.url}`,
    ],
    ["Receipt", shipped.receipt.receiptId],
    ["Delivery", shipped.delivery],
  ]);

const presenter = <TValue, TCommand extends string>(
  command: TCommand,
  toText: (value: TValue) => string,
): NodeResultPresenter<
  TValue,
  { readonly command: TCommand; readonly result: TValue }
> => ({
  toResult: (value) => ({ command, result: value }),
  toText: ({ result }) => toText(result),
});

/** What a ship preview reads but its confirmation does not repeat. */
const SHIP_PREVIEW_ONLY = [
  "branch",
  "commit",
  "deletions",
  "files",
  "insertions",
  "proposal",
  "pullRequest",
  "push",
  "totalFiles",
];

/** How a leaf prints its preview and its confirmation, in text and in `--json`. */
const writersOf = <
  TPreview,
  TConfirm,
  TPreviewOut extends CliSuccessResult,
  TConfirmOut extends CliSuccessResult,
>(
  context: ShipContext,
  presenters: {
    readonly confirm: NodeResultPresenter<TConfirm, TConfirmOut>;
    readonly preview: NodeResultPresenter<TPreview, TPreviewOut>;
  },
) => ({
  writeConfirm: (result: CliNodeResult<TConfirm>) =>
    writeNodeResult(result, context, presenters.confirm),
  writePreview: (result: CliNodeResult<TPreview>) =>
    writeNodeResult(result, context, presenters.preview),
});

const SHIP_PRESENTERS = {
  confirm: presenter("session.git.ship.confirm", shippedText),
  preview: presenter("session.git.ship.preview", shipText),
};

/**
 * `maia session ship <session-id> [--commit-message <text>] [--title <text>]
 * [--body <text>] [--draft]`: a preview of the commit, the push and the pull
 * request it opens or updates, then a person's confirmation. The Node pushes
 * with the host's `gh` sign-in and refuses the default branch.
 */
export const runSessionShip = (
  tokens: readonly string[],
  context: ShipContext,
): Effect.Effect<number, CliArgumentError, SecureRandom.SecureRandom> => {
  const parsed = parseOptionsWith(tokens, SHIP_OPTIONS);
  const mode = readMode(parsed, context);
  const node = shipNodeOf(context);
  return runTwoPhase({
    confirm: (preview) =>
      Effect.flatMap(
        confirmParameters(
          sessionGitShipConfirmParametersSchema,
          preview,
          SHIP_PREVIEW_ONLY,
        ),
        node.confirmSessionGitShip,
      ),
    context,
    mode,
    preview: () => previewShip(node, parsed),
    prompt: {
      describe: shipText,
      question: "Commit, push and publish this pull request?",
    },
    ...writersOf(context, SHIP_PRESENTERS),
  });
};

const isMergeMethod = (value: string): value is MergeMethod =>
  MERGE_METHODS.has(value);

const readMethod = (value: string | undefined): MergeMethod | undefined => {
  if (value === undefined || isMergeMethod(value)) return value;
  throw new CliArgumentError(
    "Option '--method' must be squash, merge or rebase.",
  );
};

/** The pull request: its address on github.com, or `--repository` and `--number`. */
const readPull = ({ options, positionals }: ParsedOptions) => {
  requirePositionals(positionals, positionals.length === 1 ? 1 : 0);
  const [url] = positionals;
  const repository = options.get("--repository");
  const number = options.get("--number");
  if (url !== undefined) {
    const matched = PULL_URL.exec(url);
    if (matched === null || repository !== undefined || number !== undefined)
      throw new CliArgumentError(
        "Name the pull request by its github.com address or by '--repository' and '--number', not both.",
      );
    return { number: Number(matched[2]), repository: matched[1] ?? "" };
  }
  if (repository === undefined || number === undefined)
    throw new CliArgumentError(
      "Name the pull request by its address or by '--repository' and '--number'.",
    );
  if (!/^[1-9]\d{0,9}$/u.test(number))
    throw new CliArgumentError("Option '--number' must be a positive integer.");
  return { number: Number(number), repository };
};

const mergeNodeOf = (context: ShipContext): MergeNode => {
  const { confirmPullRequestMerge, previewPullRequestMerge } =
    context.dependencies;
  if (
    confirmPullRequestMerge === undefined ||
    previewPullRequestMerge === undefined
  )
    throw new CliArgumentError("Pull request merge is unavailable.");
  return { confirmPullRequestMerge, previewPullRequestMerge };
};

const previewMerge = (
  node: MergeNode,
  parsed: ParsedOptions,
): CliNodeEffect<MergePreview> => {
  const pull = readPull(parsed);
  const mergeMethod = readMethod(parsed.options.get("--method"));
  return Effect.flatMap(
    commandIdentifier(parsed.options.get("--command-id")),
    (commandId) =>
      node.previewPullRequestMerge({
        ...pull,
        commandId,
        ...(mergeMethod === undefined ? {} : { mergeMethod }),
      }),
  );
};

const mergeText = (preview: MergePreview): string =>
  fields([
    ["Pull request", `${preview.repository}#${String(preview.number)}`],
    ["Title", preview.title],
    ["Into", `${preview.base} from ${preview.head}`],
    ["Head", preview.headRevision],
    ["Method", preview.mergeMethod],
    ["Allowed", preview.allowedMethods.join(", ")],
    ["State", preview.mergeState],
    ["Address", preview.url],
    ["Command", preview.commandId],
    ["Valid until", preview.validUntil],
  ]);

const mergedText = (merged: Merged): string =>
  fields([
    ["Pull request", `${merged.repository}#${String(merged.number)}`],
    ["Method", merged.mergeMethod],
    ["Merge commit", merged.mergeRevision],
    ["Outcome", merged.outcome],
    ["Receipt", merged.receipt.receiptId],
    ["Delivery", merged.delivery],
  ]);

/** What a merge preview reads but its confirmation does not repeat. */
const MERGE_PREVIEW_ONLY = [
  "allowedMethods",
  "base",
  "head",
  "mergeState",
  "proposal",
  "title",
  "url",
];

const MERGE_PRESENTERS = {
  confirm: presenter("pr.merge.confirm", mergedText),
  preview: presenter("pr.merge.preview", mergeText),
};

/**
 * `maia pr merge (<url> | --repository <owner/name> --number <n>)
 * [--method <squash|merge|rebase>]`: a preview of the open pull request
 * and the method its repository allows, then a person's confirmation that
 * merges it at the head they read, or nothing if the head moved.
 */
export const runPrMerge = (
  tokens: readonly string[],
  context: ShipContext,
): Effect.Effect<number, CliArgumentError, SecureRandom.SecureRandom> => {
  const parsed = parseOptionsWith(tokens, MERGE_OPTIONS);
  const mode = readMode(parsed, context);
  const node = mergeNodeOf(context);
  return runTwoPhase({
    confirm: (preview) =>
      Effect.flatMap(
        confirmParameters(
          prMergeConfirmParametersSchema,
          preview,
          MERGE_PREVIEW_ONLY,
        ),
        node.confirmPullRequestMerge,
      ),
    context,
    mode,
    preview: () => previewMerge(node, parsed),
    prompt: {
      describe: mergeText,
      question: "Merge this pull request at this head?",
    },
    ...writersOf(context, MERGE_PRESENTERS),
  });
};
