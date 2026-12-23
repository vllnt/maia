import type { InboxShowResult } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  parseOptions,
  reportError,
  requirePositionals,
} from "../../../command-line/index.js";
import { commandIdentifier } from "../../../local-node/index.js";
import { describeProposal, proposerOf } from "../output/index.js";

import { type ApprovalVerb, requirePerson } from "./core.js";
import {
  confirmed,
  type Decision,
  notConfirmed,
  OPTIONS,
  readDecision,
  resolveAnswer,
} from "./decision.js";
import { missingInbox, writeInbox } from "./inbox.js";

const INBOX_FLAGS = {
  answer: new Set<string>(),
  approve: new Set(["--for-session"]),
  deny: new Set<string>(),
} as const;

type InboxAnswering = {
  readonly itemId: string;
  readonly options: ReadonlyMap<string, string>;
  readonly requested: Decision;
  readonly respond: NonNullable<
    CommandContext["dependencies"]["respondToInboxItem"]
  >;
  readonly show: NonNullable<CommandContext["dependencies"]["showInboxItem"]>;
};

/**
 * An item with no request to answer. A secret request names the command that
 * does answer it, since an answer cannot carry a value.
 */
const holdsNoRequest = (
  context: CommandContext,
  {
    itemId,
    secretName,
  }: { readonly itemId: string; readonly secretName?: string },
): number =>
  reportError(
    {
      code: "invalid_argument",
      message:
        secretName === undefined
          ? `${itemId} holds no request to answer: settle it or snooze it.`
          : `${itemId} asks for the secret ${secretName}, which an answer cannot carry: run 'maia secret set ${secretName}'.`,
      retryable: false,
    },
    context,
  );

type Proposal = NonNullable<InboxShowResult["confirmation"]>;

/** A person confirms a bot's proposal at the terminal; a denial needs no prompt. */
const proposalConfirmed = (
  context: CommandContext,
  proposal: Proposal,
  decision: Decision,
): Effect.Effect<boolean> => {
  context.io.stderr(`${describeProposal(proposal)}\n`);
  const prompt = context.io.prompt;
  if (decision.decision === "deny") return Effect.succeed(true);
  if (prompt === undefined) return Effect.succeed(false);
  return Effect.map(
    prompt(
      `Run ${proposal.operation} as you, as ${proposerOf(proposal)} proposed? [y/N] `,
    ),
    (answer) => ["y", "yes"].includes((answer ?? "").toLowerCase()),
  );
};

/**
 * A bot's proposal (B4): `approve` runs it as the person, `deny` refuses it.
 * The answer binds the digest of the proposal read, so the Node refuses it if
 * the proposal is not the one shown.
 */
const decideProposal = (
  context: CommandContext,
  { itemId, options, requested, respond }: InboxAnswering,
  proposal: Proposal,
): CommandEffect =>
  Effect.gen(function* () {
    if (requested.decision !== "approve" && requested.decision !== "deny")
      throw new CliArgumentError(
        `${itemId} holds a bot's proposal: approve it or deny it.`,
      );
    if (!(yield* proposalConfirmed(context, proposal, requested)))
      return reportError(
        {
          code: "invalid_argument",
          message: "Nothing confirmed; the proposal waits until it expires.",
          retryable: false,
        },
        context,
      );
    const commandId = yield* commandIdentifier(options.get("--command-id"));
    return writeInbox(context)(
      yield* respond({
        ...requested,
        commandId,
        itemId,
        requestDigest: proposal.requestDigest,
      }),
    );
  });

/**
 * Shows the item, confirms an approval with the person, then answers with the
 * digest of the request read: the Node refuses the answer if the request
 * changed since.
 */
const answerInbox = (
  context: CommandContext,
  answering: InboxAnswering,
): CommandEffect =>
  Effect.gen(function* () {
    const { itemId, options, requested, respond, show } = answering;
    const shown = yield* show({ itemId });
    if (!shown.ok) return writeInbox(context)(shown);
    const { approval, confirmation, item } = shown.value;
    if (confirmation !== undefined)
      return yield* decideProposal(context, answering, confirmation);
    if (approval === undefined) return holdsNoRequest(context, item);
    const decision = resolveAnswer(approval, requested);
    if (
      !(yield* confirmed(context, { approval, asCoordinator: false, decision }))
    )
      return notConfirmed(context);
    const commandId = yield* commandIdentifier(options.get("--command-id"));
    return writeInbox(context)(
      yield* respond({
        ...decision,
        commandId,
        itemId,
        requestDigest: approval.requestDigest,
      }),
    );
  });

export const decideInbox = (
  verb: ApprovalVerb,
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  const { respondToInboxItem, showInboxItem } = context.dependencies;
  if (respondToInboxItem === undefined || showInboxItem === undefined)
    return missingInbox("answer");
  requirePerson(context, verb, "inbox");
  const parsed = parseOptions(tokens, OPTIONS[verb], INBOX_FLAGS[verb]);
  requirePositionals(parsed.positionals, 1);
  return answerInbox(context, {
    itemId: parsed.positionals[0] ?? "",
    options: parsed.options,
    requested: readDecision(verb, parsed.options, parsed.flags),
    respond: respondToInboxItem,
    show: showInboxItem,
  });
};
