import {
  answerTextOf,
  type Approval,
  type ApprovalListResult,
  type ApprovalQuestion,
  type ApprovalRespondParameters,
  type InboxListParameters,
  type InboxListResult,
  type InboxShowResult,
  mergeNodePages,
  type NodeAnswer,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { listEach, writeMerged } from "../../address-space/index.js";
import {
  CliArgumentError,
  CliRefusalError,
  type CommandContext,
  type CommandEffect,
  parseOptions,
  readOptionalRevision,
  readPageSize,
  reportError,
  requirePositionals,
  writeNodeResult,
} from "../../command-line/index.js";
import {
  changeAtRevision,
  type CliNodeEffect,
  type CliNodeResult,
  commandIdentifier,
  holdsSessionCredential,
} from "../../local-node/index.js";

import {
  type ApprovalCliResult,
  type CliInboxResult,
  describeApproval,
  describeProposal,
  formatApprovalResult,
  formatInboxResult,
  formatMergedApprovals,
  formatMergedInbox,
  type InboxCliResult,
  proposerOf,
} from "./output/index.js";

type ApprovalVerb = "answer" | "approve" | "deny";

const missing = (name: string, client = "approval") =>
  Effect.die(new Error(`Missing ${client} client: ${name}.`));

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

/**
 * A person answers at a terminal that can prompt; a script, a pipe or an
 * agent's shell cannot. A Session credential may answer a question without a
 * terminal: the Node admits it for its children's questions alone (D-186).
 * `--as-coordinator` answers as the coordinator principal instead, without a
 * terminal, where the Project grants it (D-199).
 */
const requirePerson = (
  context: CommandContext,
  verb: string,
  command = "session approval",
): void => {
  if (context.io.interactive !== true || context.io.prompt === undefined)
    throw new CliRefusalError({
      error: {
        code: "permission_denied",
        message: `Only a person can ${verb}: run 'maia ${command} ${verb}' at an interactive terminal, or answer from Desktop.`,
        retryable: false,
      },
    });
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

type Decision = Pick<
  ApprovalRespondParameters,
  "answer" | "answers" | "decision" | "reason"
>;

/** `--answers '[["option_1"],["Lint","Tests"]]'`: per question, option IDs or a person's own words. */
const decodeAnswers = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(Schema.Array(Schema.String))),
);

const readAnswers = (value: string): Decision => {
  const answers = Option.getOrUndefined(decodeAnswers(value));
  if (answers === undefined)
    throw new CliArgumentError(
      "Option '--answers' takes a JSON list with one list of answers per question.",
    );
  return { answer: "", answers, decision: "answer" };
};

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
  const answers = options.get("--answers");
  if (
    [text, option, answers].filter((given) => given !== undefined).length !== 1
  )
    throw new CliArgumentError(
      "Answer with one of '--text', '--option' or '--answers'.",
    );
  if (answers !== undefined) return readAnswers(answers);
  return { answer: text ?? option ?? "", decision: "answer" };
};

const OPTION_ID = /^option_\d+$/u;

/** An option ID's label, or the person's own words; the CLI refuses an ID the question does not offer. */
const labelOf = (
  question: ApprovalQuestion | undefined,
  entry: string,
  index: number,
): string => {
  const label = question?.options?.find(
    ({ optionId }) => optionId === entry,
  )?.label;
  if (label !== undefined) return label;
  if (OPTION_ID.test(entry))
    throw new CliArgumentError(
      `Question ${String(index + 1)} offers no option '${entry}'.`,
    );
  return entry;
};

/** Each question's option IDs as their labels, with the one text they read as. */
const resolveAnswers = (
  approval: Approval,
  answers: readonly (readonly string[])[],
): Decision => {
  const { questions } = approval;
  if (questions === undefined)
    throw new CliArgumentError(
      "This request asks one question: answer with '--text' or '--option'.",
    );
  const labels = answers.map((entries, index) =>
    entries.map((entry) => labelOf(questions[index], entry, index)),
  );
  return {
    answer: answerTextOf(questions, labels),
    answers: labels,
    decision: "answer",
  };
};

/** An option id answers with its label, the text the worker reads. */
const resolveAnswer = (approval: Approval, decision: Decision): Decision => {
  if (decision.answers !== undefined)
    return resolveAnswers(approval, decision.answers);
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
  answer: new Set(["--answers", "--command-id", "--option", "--text"]),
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

/*
 * The inbox: what waits for the person on every Node. It answers a request
 * through the same decision code as `session approval`, so it lives here.
 */

const INBOX_MAX_LIMIT = 50;
const INBOX_STATES = ["open", "settled", "snoozed"] as const;

const missingInbox = (name: string) => missing(name, "inbox");

const writeInbox =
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
const writeMergedInbox = (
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

const readInboxState = (
  value: string | undefined,
): InboxListParameters["state"] => {
  const state = INBOX_STATES.find((candidate) => candidate === value);
  if (value !== undefined && state === undefined)
    throw new CliArgumentError(
      "Option '--state' must be open, snoozed or settled.",
    );
  return state;
};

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

const decideInbox = (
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
const changeInbox = (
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
