import type { Approval, ApprovalRespondParameters } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  parseOptions,
  reportError,
  requirePositionals,
  writeNodeResult,
} from "../command-line/index.js";
import { type CliNodeResult, commandIdentifier } from "../local-node/index.js";

import { type ApprovalCliResult, describeApproval } from "./output/index.js";

const USAGE = {
  answer:
    "maia answer <approval-id> (--text <answer> | --option <option-id>) [--command-id <id>]",
  approvals:
    "maia approvals list [--session <session-id>] [--all] [--limit <1..50>] | maia approvals show <approval-id>",
  approve: "maia approve <approval-id> [--for-session] [--command-id <id>]",
  deny: "maia deny <approval-id> [--reason <text>] [--command-id <id>]",
} as const;

export type ApprovalVerb = keyof typeof USAGE;

const missing = (name: string) =>
  Effect.die(new Error(`Missing approval client: ${name}.`));

const write =
  (context: CommandContext) =>
  (result: CliNodeResult<ApprovalCliResult>): number =>
    writeNodeResult(result, context, (value) => ({
      command: value.method,
      result: value,
    }));

const readLimit = (value: string | undefined): number => {
  if (value === undefined) return 20;
  if (!/^[1-9]\d?$/u.test(value) || Number(value) > 50)
    throw new CliArgumentError(
      "Option '--limit' must be an integer from 1 to 50.",
    );
  return Number(value);
};

const runList = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  const parsed = parseOptions(
    tokens,
    new Set(["--limit", "--session"]),
    new Set(["--all"]),
  );
  requirePositionals(parsed.positionals, 0, USAGE.approvals);
  const session = parsed.options.get("--session");
  const { listApprovals } = context.dependencies;
  if (listApprovals === undefined) return missing("list");
  return Effect.map(
    listApprovals({
      limit: readLimit(parsed.options.get("--limit")),
      ...(parsed.flags.has("--all") ? { pendingOnly: false } : {}),
      ...(session === undefined ? {} : { sessionId: session }),
    }),
    write(context),
  );
};

/** `maia approvals list|show`: what workers wait on a person for. */
const runApprovals = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  const [action = "", ...rest] = tokens;
  if (action === "list") return runList(rest, context);
  if (action !== "show")
    throw new CliArgumentError(`Usage: ${USAGE.approvals}.`);
  requirePositionals(rest, 1, USAGE.approvals);
  const { showApproval } = context.dependencies;
  if (showApproval === undefined) return missing("show");
  return Effect.map(
    showApproval({ approvalId: rest[0] ?? "" }),
    write(context),
  );
};

/**
 * A person answers at a terminal that can prompt; a script, a pipe or an
 * agent's shell cannot.
 */
const requirePerson = (context: CommandContext, verb: ApprovalVerb): void => {
  if (context.io.interactive !== true || context.io.prompt === undefined)
    throw new CliArgumentError(
      `Only a person can ${verb}: run 'maia ${verb}' at an interactive terminal, or answer from Desktop.`,
    );
};

type Decision = Pick<
  ApprovalRespondParameters,
  "answer" | "decision" | "reason"
>;

const readDecision = (
  verb: Exclude<ApprovalVerb, "approvals">,
  options: ReadonlyMap<string, string>,
  flags: ReadonlySet<string>,
): Decision => {
  if (verb === "approve")
    return {
      decision: flags.has("--for-session") ? "approve_for_session" : "approve",
    };
  if (verb === "deny") {
    const reason = options.get("--reason");
    return { decision: "deny", ...(reason === undefined ? {} : { reason }) };
  }
  const text = options.get("--text");
  const option = options.get("--option");
  if ((text === undefined) === (option === undefined))
    throw new CliArgumentError(`Usage: ${USAGE.answer}.`);
  return { answer: text ?? option ?? "", decision: "answer" };
};

/** An option id answers with its label, the text the worker reads. */
const resolveAnswer = (approval: Approval, decision: Decision): Decision => {
  if (decision.decision !== "answer" || approval.options === undefined)
    return decision;
  const chosen = approval.options.find(
    (option) => option.optionId === decision.answer,
  );
  return chosen === undefined
    ? decision
    : { ...decision, answer: chosen.label };
};

const OPTIONS = {
  answer: new Set(["--command-id", "--option", "--text"]),
  approve: new Set(["--command-id"]),
  deny: new Set(["--command-id", "--reason"]),
} as const;

/** Approving runs something a worker could not: the person confirms what they read. */
const confirmed = (
  context: CommandContext,
  approval: Approval,
  decision: Decision,
): Effect.Effect<boolean> => {
  context.io.stderr(`${describeApproval(approval)}\n`);
  if (
    decision.decision !== "approve" &&
    decision.decision !== "approve_for_session"
  )
    return Effect.succeed(true);
  const scope =
    decision.decision === "approve_for_session"
      ? "for this Session until its worker restarts"
      : "once";
  const prompt = context.io.prompt;
  if (prompt === undefined) return Effect.succeed(false);
  return Effect.map(
    prompt(`Approve this ${approval.kind} ${scope}? [y/N] `),
    (answer) => ["y", "yes"].includes((answer ?? "").toLowerCase()),
  );
};

const notConfirmed = (context: CommandContext): number =>
  reportError(
    {
      code: "invalid_argument",
      message:
        "Nothing approved; the worker still waits until the request expires.",
      retryable: false,
    },
    context,
  );

type DecisionInput = {
  readonly approvalId: string;
  readonly commandId?: string;
  readonly requested: Decision;
};

/** Shows the request, confirms an approval, then answers with the digest read. */
const decide = (context: CommandContext, input: DecisionInput) => {
  const { respondToApproval, showApproval } = context.dependencies;
  if (respondToApproval === undefined || showApproval === undefined)
    return missing("decision");
  return Effect.gen(function* () {
    const shown = yield* showApproval({ approvalId: input.approvalId });
    if (!shown.ok) return write(context)(shown);
    const { approval } = shown.value;
    const decision = resolveAnswer(approval, input.requested);
    if (!(yield* confirmed(context, approval, decision)))
      return notConfirmed(context);
    const commandId = yield* commandIdentifier(input.commandId);
    return write(context)(
      yield* respondToApproval({
        ...decision,
        approvalId: input.approvalId,
        commandId,
        requestDigest: approval.requestDigest,
      }),
    );
  });
};

/** `maia approve|deny|answer <approval-id>`: a person's decision on what they read. */
const runDecision = (
  verb: Exclude<ApprovalVerb, "approvals">,
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  requirePerson(context, verb);
  const parsed = parseOptions(
    tokens,
    OPTIONS[verb],
    verb === "approve" ? new Set(["--for-session"]) : new Set(),
  );
  requirePositionals(parsed.positionals, 1, USAGE[verb]);
  const commandId = parsed.options.get("--command-id");
  return decide(context, {
    approvalId: parsed.positionals[0] ?? "",
    ...(commandId === undefined ? {} : { commandId }),
    requested: readDecision(verb, parsed.options, parsed.flags),
  });
};

/** One command family over `approval.*`: `approvals`, `approve`, `deny` and `answer`. */
export const runApprovalCommand =
  (verb: ApprovalVerb) =>
  (tokens: readonly string[], context: CommandContext): CommandEffect =>
    verb === "approvals"
      ? runApprovals(tokens, context)
      : runDecision(verb, tokens, context);
