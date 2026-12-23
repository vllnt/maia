import type { LocalNodeClient } from "@maiaos/sdk";

import { fields } from "../../command-line/emit/index.js";
import {
  CliArgumentError,
  type OptionSpec,
  type ParsedOptions,
  requirePositionals,
} from "../../command-line/input/index.js";
import { TWO_PHASE_FLAGS } from "../../command-line/two-phase/index.js";

export type MergePreview = Awaited<
  ReturnType<LocalNodeClient["previewPullRequestMerge"]>
>;
type Merged = Awaited<ReturnType<LocalNodeClient["confirmPullRequestMerge"]>>;
type MergeMethod = MergePreview["mergeMethod"];

export const MERGE_OPTIONS: OptionSpec = {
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

const isMergeMethod = (value: string): value is MergeMethod =>
  MERGE_METHODS.has(value);

export const readMethod = (
  value: string | undefined,
): MergeMethod | undefined => {
  if (value === undefined || isMergeMethod(value)) return value;
  throw new CliArgumentError(
    "Option '--method' must be squash, merge or rebase.",
  );
};

/** The pull request: its address on github.com, or `--repository` and `--number`. */
export const readPull = ({ options, positionals }: ParsedOptions) => {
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

export const mergeText = (preview: MergePreview): string =>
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

export const mergedText = (merged: Merged): string =>
  fields([
    ["Pull request", `${merged.repository}#${String(merged.number)}`],
    ["Method", merged.mergeMethod],
    ["Merge commit", merged.mergeRevision],
    ["Outcome", merged.outcome],
    ["Receipt", merged.receipt.receiptId],
    ["Delivery", merged.delivery],
  ]);

/** What a merge preview reads but its confirmation does not repeat. */
export const MERGE_PREVIEW_ONLY = [
  "allowedMethods",
  "base",
  "head",
  "mergeState",
  "proposal",
  "title",
  "url",
];
