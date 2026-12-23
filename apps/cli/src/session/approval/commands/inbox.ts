import {
  type InboxListParameters,
  type InboxListResult,
  mergeNodePages,
  type NodeAnswer,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import { writeMerged } from "../../../address-space/index.js";
import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  parseOptions,
  readOptionalRevision,
  requirePositionals,
  writeNodeResult,
} from "../../../command-line/index.js";
import {
  changeAtRevision,
  type CliNodeEffect,
  type CliNodeResult,
  commandIdentifier,
} from "../../../local-node/index.js";
import {
  type CliInboxResult,
  formatInboxResult,
  formatMergedInbox,
  type InboxCliResult,
} from "../output/index.js";

import { missing } from "./core.js";

export const INBOX_MAX_LIMIT = 50;
const INBOX_STATES = ["open", "settled", "snoozed"] as const;

export const missingInbox = (name: string) => missing(name, "inbox");

export const writeInbox =
  (context: CommandContext) =>
  (result: CliNodeResult<InboxCliResult>): number =>
    writeNodeResult(result, context, {
      toResult: (value): CliInboxResult => ({
        command: value.method,
        result: value,
      }),
      toText: formatInboxResult,
    });

/** Every Node's items, newest first, each labeled with its Node. */
export const writeMergedInbox = (
  context: CommandContext,
  answers: readonly NodeAnswer<InboxListResult>[],
): number => {
  const { items, nodes } = mergeNodePages(answers);
  return writeMerged(
    context,
    {
      command: "inbox.list" as const,
      result: {
        items: [...items].sort(
          (a, b) =>
            b.createdAt.localeCompare(a.createdAt) ||
            b.itemId.localeCompare(a.itemId),
        ),
        method: "inbox.list" as const,
        nodes,
      },
    },
    formatMergedInbox,
  );
};

export const readInboxState = (
  value: string | undefined,
): InboxListParameters["state"] => {
  const state = INBOX_STATES.find((candidate) => candidate === value);
  if (value !== undefined && state === undefined)
    throw new CliArgumentError(
      "Option '--state' must be open, snoozed or settled.",
    );
  return state;
};

const parseChange = (tokens: readonly string[], snooze: boolean) => {
  const parsed = parseOptions(
    tokens,
    new Set([
      "--command-id",
      "--expected-revision",
      ...(snooze ? ["--until"] : []),
    ]),
  );
  requirePositionals(parsed.positionals, 1);
  const until = parsed.options.get("--until");
  if (snooze && until === undefined)
    throw new CliArgumentError("Option '--until' is required.");
  const itemId = parsed.positionals[0] ?? "";
  return {
    commandId: parsed.options.get("--command-id"),
    itemId,
    named: readOptionalRevision(parsed.options),
    retry:
      until === undefined
        ? `inbox settle ${itemId}`
        : `inbox snooze ${itemId} --until ${until}`,
    until,
  };
};

/** The settle of the item, or its snooze when `until` names the moment it opens again. */
const sendChange = (
  { settleInboxItem, snoozeInboxItem }: CommandContext["dependencies"],
  input: {
    readonly commandId: string;
    readonly expectedRevision: string;
    readonly itemId: string;
  },
  until?: string,
): CliNodeEffect<InboxCliResult> =>
  (until === undefined
    ? settleInboxItem?.(input)
    : snoozeInboxItem?.({ ...input, until })) ?? missingInbox("change");

/**
 * `maia inbox settle|snooze <inbox-id>`: a change to the item at the revision
 * the person named, or else at the one a read of the item shows now.
 */
export const changeInbox = (
  tokens: readonly string[],
  context: CommandContext,
  snooze: boolean,
): CommandEffect => {
  const { dependencies } = context;
  const { showInboxItem } = dependencies;
  const { commandId: given, itemId, ...change } = parseChange(tokens, snooze);
  if (showInboxItem === undefined) return missingInbox("show");
  return Effect.gen(function* () {
    const commandId = yield* commandIdentifier(given);
    const changed = yield* changeAtRevision(change.named, {
      change: (expectedRevision) =>
        sendChange(
          dependencies,
          { commandId, expectedRevision, itemId },
          change.until,
        ),
      read: () => showInboxItem({ itemId }),
      retry: change.retry,
      revisionOf: ({ item }) => ({ ok: true, value: item.revision }),
    });
    return writeInbox(context)(changed);
  });
};
