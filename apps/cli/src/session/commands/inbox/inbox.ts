import {
  MAX_SESSION_INBOX_CHECK_LIMIT,
  MAX_SESSION_MESSAGE_BODY_BYTES,
  type SessionInboxAckResult,
  type SessionInboxCheckResult,
  type SessionMessageSendResult,
} from "@maiaos/sdk";
import { Effect } from "effect";

import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  parseOptions,
  readExpectedRevision,
  requirePositionals,
} from "../../../command-line/index.js";
import { writeSessionResult } from "../../output/index.js";

export const requireSessionOption = (
  options: ReadonlyMap<string, string>,
  name: string,
): string => {
  const value = options.get(name);
  if (value !== undefined) return value;
  throw new CliArgumentError(`Option '${name}' is required.`);
};

const requireAttachedFlag = (flags: ReadonlySet<string>): void => {
  if (flags.has("--attached")) return;
  throw new CliArgumentError("Option '--attached' is required.");
};

const summarizeMessageSend = (result: SessionMessageSendResult) => ({
  delivery: result.delivery,
  deliveryId: result.deliveryId,
  mailboxId: result.mailboxId,
  message: {
    createdAt: result.message.createdAt,
    digest: result.message.digest,
    id: result.message.id,
    recipientSessionId: result.message.recipientSessionId,
    senderSessionId: result.message.senderSessionId,
    workspaceId: result.message.workspaceId,
  },
  receipt: result.receipt,
  sequence: result.sequence,
});

const readSessionMessageBody = (context: CommandContext) => {
  if (context.io.stdin === undefined)
    throw new CliArgumentError("Session message body requires standard input.");
  return context.io.stdin({
    label: "Session message body",
    maxBytes: MAX_SESSION_MESSAGE_BODY_BYTES,
    maxChunks: 256,
  });
};

const parseSessionMessageSend = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id", "--session", "--subject"]),
    new Set(["--attached", "--body-stdin"]),
  );
  requirePositionals(parsed.positionals, 0);
  requireAttachedFlag(parsed.flags);
  if (!parsed.flags.has("--body-stdin"))
    throw new CliArgumentError("Option '--body-stdin' is required.");
  const recipientSessionId = requireSessionOption(parsed.options, "--session");
  const commandId = parsed.options.get("--command-id");
  return {
    ...(commandId === undefined ? {} : { commandId }),
    recipientSessionId,
    subject: requireSessionOption(parsed.options, "--subject"),
  };
};

export const runSessionMessageSend = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const input = parseSessionMessageSend(tokens);
    const operation = context.dependencies.sendAttachedSessionMessage;
    if (operation === undefined)
      throw new CliArgumentError("Attached Session messaging is unavailable.");
    const result = yield* operation({
      ...input,
      body: yield* readSessionMessageBody(context),
    });
    return writeSessionResult(result, context, (value) => ({
      command: "session.message.send",
      result: summarizeMessageSend(value),
    }));
  });

const projectInboxDelivery = (
  delivery: SessionInboxCheckResult["deliveries"][number],
) => ({
  attemptCount: delivery.attemptCount,
  deliveryId: delivery.id,
  firstCheckedAt: delivery.firstCheckedAt,
  lastCheckedAt: delivery.lastCheckedAt,
  mailboxId: delivery.mailboxId,
  message: delivery.message,
  sequence: delivery.sequence,
});

const readSessionInboxLimit = (value: string): number => {
  if (!/^\d+$/u.test(value))
    throw new CliArgumentError("Session inbox limit must be an integer.");
  const limit = Number(value);
  if (limit >= 1 && limit <= MAX_SESSION_INBOX_CHECK_LIMIT) return limit;
  throw new CliArgumentError(
    `Session inbox limit must be from 1 to ${String(MAX_SESSION_INBOX_CHECK_LIMIT)}.`,
  );
};

const parseSessionInboxCheck = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--limit"]),
    new Set(["--attached"]),
  );
  requirePositionals(parsed.positionals, 0);
  requireAttachedFlag(parsed.flags);
  const limit = parsed.options.get("--limit");
  return {
    ...(limit === undefined ? {} : { limit: readSessionInboxLimit(limit) }),
  };
};

export const runSessionInboxCheck = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const operation = context.dependencies.checkAttachedSessionInbox;
    if (operation === undefined)
      throw new CliArgumentError("Attached Session inbox is unavailable.");
    const result = yield* operation(parseSessionInboxCheck(tokens));
    return writeSessionResult(result, context, (value) => ({
      command: "session.inbox.check",
      result: {
        count: value.deliveries.length,
        deliveries: value.deliveries.map(projectInboxDelivery),
        mailboxId: value.mailbox.id,
        mailboxRevision: value.mailbox.revision,
      },
    }));
  });

const summarizeInboxAck = (result: SessionInboxAckResult) => ({
  delivery: result.delivery,
  deliveryRecord: {
    acknowledgedAt: result.deliveryRecord.acknowledgedAt,
    acknowledgingSessionId: result.deliveryRecord.acknowledgingSessionId,
    deliveryId: result.deliveryRecord.id,
    mailboxId: result.deliveryRecord.mailboxId,
    messageId: result.deliveryRecord.message.id,
    sequence: result.deliveryRecord.sequence,
  },
  mailboxId: result.mailboxId,
  mailboxRevision: result.mailboxRevision,
  receipt: result.receipt,
});

const parseSessionInboxAck = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id", "--expected-mailbox-revision"]),
    new Set(["--attached"]),
  );
  requirePositionals(parsed.positionals, 1);
  requireAttachedFlag(parsed.flags);
  const deliveryId = parsed.positionals[0];
  if (deliveryId === undefined)
    throw new CliArgumentError("The delivery identifier is missing.");
  const commandId = parsed.options.get("--command-id");
  return {
    ...(commandId === undefined ? {} : { commandId }),
    deliveryId,
    expectedMailboxRevision: readExpectedRevision(
      parsed.options.get("--expected-mailbox-revision"),
    ),
  };
};

export const runSessionInboxAck = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const operation = context.dependencies.acknowledgeAttachedSessionDelivery;
    if (operation === undefined)
      throw new CliArgumentError(
        "Attached Session acknowledgement is unavailable.",
      );
    const result = yield* operation(parseSessionInboxAck(tokens));
    return writeSessionResult(result, context, (value) => ({
      command: "session.inbox.ack",
      result: summarizeInboxAck(value),
    }));
  });
