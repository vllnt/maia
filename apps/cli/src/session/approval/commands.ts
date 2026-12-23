import {
  type ApprovalListResult,
  type InboxListResult,
  mergeNodePages,
  type NodeAnswer,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import { listEach, writeMerged } from "../../address-space/index.js";
import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  parseOptions,
  readPageSize,
  reportError,
  requirePositionals,
} from "../../command-line/index.js";
import { holdsSessionCredential } from "../../local-node/index.js";

import {
  changeInbox,
  decide,
  decideInbox,
  decisionFor,
  INBOX_MAX_LIMIT,
  missing,
  missingInbox,
  parseAnswer,
  readInboxState,
  requirePerson,
  runDecision,
  statusUnreadable,
  write,
  writeInbox,
  writeMergedInbox,
} from "./commands/index.js";
import { formatMergedApprovals } from "./output/index.js";

const readLimit = (value: string | undefined): number => {
  if (value === undefined) return 20;
  if (!/^[1-9]\d?$/u.test(value) || Number(value) > 50)
    throw new CliArgumentError(
      "Option '--limit' must be an integer from 1 to 50.",
    );
  return Number(value);
};

/**
 * Every Node's approvals, each labeled with its Node: the pending ones of
 * every Node first, then the resolved ones `--all` adds.
 */
const writeMergedApprovals = (
  context: CommandContext,
  answers: readonly NodeAnswer<ApprovalListResult>[],
): number => {
  const { items, nodes } = mergeNodePages(answers);
  const pending = items.filter((item) => item.status === "pending");
  const result = {
    items: [...pending, ...items.filter((item) => item.status !== "pending")],
    method: "approval.list" as const,
    nodes,
  };
  return writeMerged(
    context,
    { command: "approval.list" as const, result },
    formatMergedApprovals,
  );
};

/**
 * `maia session approval list`: a Session's approvals on the Node its route
 * chose, or, without `--session`, every Node's, each labeled with its Node.
 */
export const runApprovalList = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  const parsed = parseOptions(
    tokens,
    new Set(["--limit", "--session"]),
    new Set(["--all"]),
  );
  requirePositionals(parsed.positionals, 0);
  const session = parsed.options.get("--session");
  const input = {
    limit: readLimit(parsed.options.get("--limit")),
    ...(parsed.flags.has("--all") ? { pendingOnly: false } : {}),
    ...(session === undefined ? {} : { sessionId: session }),
  };
  const read = (dependencies: CommandContext["dependencies"]) =>
    dependencies.listApprovals?.(input) ?? missing("list");
  if (session !== undefined)
    return Effect.map(read(context.dependencies), write(context));
  return listEach<ApprovalListResult>(context, {
    merged: (answers) => writeMergedApprovals(context, answers),
    paged: false,
    read,
    sole: write(context),
  });
};

/** `maia session approval show <approval-id>`. */
export const runApprovalShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  const rest = tokens;
  requirePositionals(rest, 1);
  const { showApproval } = context.dependencies;
  if (showApproval === undefined) return missing("show");
  return Effect.map(
    showApproval({ approvalId: rest[0] ?? "" }),
    write(context),
  );
};

/*
 * The leaves' gates: the CLI runs them before it routes a leaf or resolves
 * its references, so a refusal reaches no Node. The runners check again.
 */

/** `session approval approve|deny|answer`: a person, unless `--as-coordinator`, or a Session credential that answers. */
export const gateApprovalDecision = (
  tokens: readonly string[],
  context: CommandContext,
  path: readonly string[],
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const verb = path.at(-1) ?? "";
    if (tokens.includes("--as-coordinator")) return;
    if (verb === "answer" && (yield* holdsSessionCredential)) return;
    requirePerson(context, verb);
  });

/** `inbox approve|deny|answer`: a person. */
export const gateInboxDecision = (
  _tokens: readonly string[],
  context: CommandContext,
  path: readonly string[],
): Effect.Effect<void> =>
  Effect.sync(() => {
    requirePerson(context, path.at(-1) ?? "", "inbox");
  });

/** `session answer`: a person, unless `--as-coordinator` or a Session credential; the prompt's own checks follow on the Node. */
export const gateSessionAnswer = (
  tokens: readonly string[],
  context: CommandContext,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    if (tokens.includes("--as-coordinator")) return;
    if (yield* holdsSessionCredential) return;
    requirePerson(context, "answer", "session");
  });

/** `maia session approval approve <approval-id>`. */
export const runApprovalApprove = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => runDecision("approve", tokens, context);

/** `maia session approval deny <approval-id>`. */
export const runApprovalDeny = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => runDecision("deny", tokens, context);

/** `maia session approval answer <approval-id>`. */
export const runApprovalAnswer = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => runDecision("answer", tokens, context);

/**
 * `maia session answer <session-id> <answer> --prompt <approval-id>`: the
 * answer to the prompt that `session show` printed, through `approval.respond`
 * with the same checks as `session approval answer|approve|deny`. The answer
 * must name the prompt ID, so an answer meant for one prompt never lands on the one that
 * replaced it: the Node refuses a prompt once it has resolved, expired or
 * changed, and the prompt must belong to the Session. A Session with an
 * unknown status gets no answer. The original `--command-id` retries an answer
 * that went through: the Node replays the receipt.
 */
export const runSessionAnswer = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  const { sessionId, text, ...input } = parseAnswer(tokens);
  return Effect.gen(function* () {
    const credential = yield* holdsSessionCredential;
    const shown = yield* context.dependencies.showSession(sessionId);
    if (!shown.ok) return reportError(shown.error, context);
    if (shown.value.session.status === "unknown")
      return statusUnreadable(context);
    const { asCoordinator } = input;
    return yield* decide(context, {
      ...input,
      requested: (approval) =>
        decisionFor(context, approval, {
          asCoordinator,
          credential,
          sessionId,
          text,
        }),
    });
  });
};

/*
 * The inbox: what waits for the person on every Node. It answers a request
 * through the same decision code as `session approval`, so it lives here.
 */

/** `maia inbox list`: what waits for the person on every Node, each item labeled with its Node. */
export const runInboxList = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  const parsed = parseOptions(tokens, new Set(["--limit", "--state"]));
  requirePositionals(parsed.positionals, 0);
  const state = readInboxState(parsed.options.get("--state"));
  const input = {
    limit: readPageSize(parsed.options.get("--limit"), INBOX_MAX_LIMIT),
    ...(state === undefined ? {} : { state }),
  };
  return listEach<InboxListResult>(context, {
    merged: (answers) => writeMergedInbox(context, answers),
    paged: false,
    read: (dependencies) =>
      dependencies.listInbox?.(input) ?? missingInbox("list"),
    sole: writeInbox(context),
  });
};

/** `maia inbox show <inbox-id>`: the item, and the request it holds. */
export const runInboxShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  requirePositionals(tokens, 1);
  const { showInboxItem } = context.dependencies;
  if (showInboxItem === undefined) return missingInbox("show");
  return Effect.map(
    showInboxItem({ itemId: tokens[0] ?? "" }),
    writeInbox(context),
  );
};

/** `maia inbox approve <inbox-id>`. */
export const runInboxApprove = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => decideInbox("approve", tokens, context);

/** `maia inbox deny <inbox-id>`. */
export const runInboxDeny = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => decideInbox("deny", tokens, context);

/** `maia inbox answer <inbox-id>`. */
export const runInboxAnswer = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => decideInbox("answer", tokens, context);

/** `maia inbox settle <inbox-id>`. */
export const runInboxSettle = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => changeInbox(tokens, context, false);

/** `maia inbox snooze <inbox-id> --until <timestamp>`. */
export const runInboxSnooze = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => changeInbox(tokens, context, true);
