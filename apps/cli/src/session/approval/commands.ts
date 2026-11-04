import type {
  Approval,
  ApprovalListResult,
  ApprovalRespondParameters,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import { listEach, writeMerged } from "../../address-space/index.js";
import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  parseOptions,
  reportError,
  requirePositionals,
  writeNodeResult,
} from "../../command-line/index.js";
import { mergeLists, type NodeAnswer } from "../../fleet/index.js";
import {
  type CliNodeResult,
  commandIdentifier,
  holdsSessionCredential,
} from "../../local-node/index.js";

import {
  type ApprovalCliResult,
  describeApproval,
  formatApprovalResult,
  formatMergedApprovals,
} from "./output/index.js";

type ApprovalVerb = "answer" | "approve" | "deny";

const missing = (name: string) =>
  Effect.die(new Error(`Missing approval client: ${name}.`));

const write =
  (context: CommandContext) =>
  (result: CliNodeResult<ApprovalCliResult>): number =>
    writeNodeResult(result, context, {
      toResult: (value) => ({ command: value.method, result: value }),
      toText: formatApprovalResult,
    });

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
  const { items, nodes } = mergeLists(answers);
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

/**
 * A person answers at a terminal that can prompt; a script, a pipe or an
 * agent's shell cannot. A Session credential may answer a question without a
 * terminal: the Node admits it for its children's questions alone (D-186).
 * `--as-coordinator` answers as the coordinator principal instead, without a
 * terminal, where the Project grants it (D-199).
 */
const requirePerson = (context: CommandContext, verb: string): void => {
  if (context.io.interactive !== true || context.io.prompt === undefined)
    throw new CliArgumentError(
      `Only a person can ${verb}: run 'maia session approval ${verb}' at an interactive terminal, or answer from Desktop.`,
    );
};

type Decision = Pick<
  ApprovalRespondParameters,
  "answer" | "decision" | "reason"
>;

const readDecision = (
  verb: ApprovalVerb,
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
    throw new CliArgumentError("Answer with one of '--text' or '--option'.");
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

const FLAGS = {
  answer: new Set(["--as-coordinator"]),
  approve: new Set(["--as-coordinator", "--for-session"]),
  deny: new Set(["--as-coordinator"]),
} as const;

type Reading = {
  readonly approval: Approval;
  readonly asCoordinator: boolean;
  readonly decision: Decision;
};

/**
 * Approving runs something a worker could not: the person confirms what they
 * read. The Project's grant is a coordinator's confirmation: no prompt.
 */
const confirmed = (
  context: CommandContext,
  { approval, asCoordinator, decision }: Reading,
): Effect.Effect<boolean> => {
  context.io.stderr(`${describeApproval(approval)}\n`);
  if (
    asCoordinator ||
    (decision.decision !== "approve" &&
      decision.decision !== "approve_for_session")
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
  readonly asCoordinator: boolean;
  readonly commandId?: string;
  /** The decision, or how to pick it from the approval. */
  readonly requested: ((approval: Approval) => Decision) | Decision;
};

/** Answers with the digest the person read. */
const respond = (
  context: CommandContext,
  { approvalId, asCoordinator, commandId }: DecisionInput,
  { approval, decision }: Reading,
) =>
  Effect.gen(function* () {
    const { respondToApproval } = context.dependencies;
    if (respondToApproval === undefined) return yield* missing("decision");
    const id = yield* commandIdentifier(commandId);
    return write(context)(
      yield* respondToApproval(
        {
          ...decision,
          approvalId,
          commandId: id,
          requestDigest: approval.requestDigest,
        },
        asCoordinator,
      ),
    );
  });

/** Shows the request, confirms an approval, then answers with the digest read. */
const decide = (context: CommandContext, input: DecisionInput) => {
  const { approvalId, asCoordinator, requested } = input;
  const { respondToApproval, showApproval } = context.dependencies;
  if (respondToApproval === undefined || showApproval === undefined)
    return missing("decision");
  return Effect.gen(function* () {
    const shown = yield* showApproval({ approvalId }, asCoordinator);
    if (!shown.ok) return write(context)(shown);
    const { approval } = shown.value;
    const decision = resolveAnswer(
      approval,
      typeof requested === "function" ? requested(approval) : requested,
    );
    const reading = { approval, asCoordinator, decision };
    if (!(yield* confirmed(context, reading))) return notConfirmed(context);
    return yield* respond(context, input, reading);
  });
};

/** `maia session approval approve|deny|answer <approval-id>`: a person's decision on what they read. */
const runDecision = (
  verb: ApprovalVerb,
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const asCoordinator = tokens.includes("--as-coordinator");
    if (
      !asCoordinator &&
      (verb !== "answer" || !(yield* holdsSessionCredential))
    )
      requirePerson(context, verb);
    return yield* parseDecision(verb, tokens, context);
  });

const parseDecision = (
  verb: ApprovalVerb,
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  const parsed = parseOptions(tokens, OPTIONS[verb], FLAGS[verb]);
  requirePositionals(parsed.positionals, 1);
  const commandId = parsed.options.get("--command-id");
  return decide(context, {
    approvalId: parsed.positionals[0] ?? "",
    asCoordinator: parsed.flags.has("--as-coordinator"),
    ...(commandId === undefined ? {} : { commandId }),
    requested: readDecision(verb, parsed.options, parsed.flags),
  });
};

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
 * The decision an answer text means for a prompt: a question takes the text as
 * its answer, so a literal `approve` answers a question; any other request
 * takes `approve` or `deny`.
 */
const answerDecision = (approval: Approval, text: string): Decision => {
  if (approval.kind === "question") return { answer: text, decision: "answer" };
  const word = text.trim().toLowerCase();
  if (word === "approve" || word === "deny") return { decision: word };
  throw new CliArgumentError(
    `This ${approval.kind} request takes 'approve' or 'deny', not an answer.`,
  );
};

type Answering = {
  readonly asCoordinator: boolean;
  readonly credential: boolean;
  readonly sessionId: string;
  readonly text: string;
};

/** The decision for the prompt that the caller named, after its checks. */
const decisionFor = (
  context: CommandContext,
  approval: Approval,
  { asCoordinator, credential, sessionId, text }: Answering,
): Decision => {
  if (approval.sessionId !== sessionId)
    throw new CliArgumentError(
      `Prompt '${approval.approvalId}' belongs to ${approval.sessionId}, not ${sessionId}.`,
    );
  const decision = answerDecision(approval, text);
  const verb = decision.decision;
  if (!asCoordinator && !(credential && verb === "answer"))
    requirePerson(context, verb);
  return decision;
};

/** A Session whose status is unknown gets no answer: the prompt may not be its own. */
const statusUnreadable = (context: CommandContext): number =>
  reportError(
    {
      code: "invalid_argument",
      message: "The Session's status is unknown; no answer was sent.",
      retryable: false,
    },
    context,
  );

const parseAnswer = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id", "--prompt"]),
    new Set(["--as-coordinator"]),
  );
  requirePositionals(parsed.positionals, 2);
  const [sessionId = "", text = ""] = parsed.positionals;
  const approvalId = parsed.options.get("--prompt");
  if (approvalId === undefined)
    throw new CliArgumentError(
      "Option '--prompt' is required: name the prompt that 'session show' printed.",
    );
  const commandId = parsed.options.get("--command-id");
  return {
    approvalId,
    asCoordinator: parsed.flags.has("--as-coordinator"),
    ...(commandId === undefined ? {} : { commandId }),
    sessionId,
    text,
  };
};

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
