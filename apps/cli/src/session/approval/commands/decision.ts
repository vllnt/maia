import {
  answerTextOf,
  type Approval,
  type ApprovalQuestion,
  type ApprovalRespondParameters,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  parseOptions,
  reportError,
  requirePositionals,
} from "../../../command-line/index.js";
import {
  commandIdentifier,
  holdsSessionCredential,
} from "../../../local-node/index.js";
import { describeApproval } from "../output/index.js";

import { type ApprovalVerb, missing, requirePerson, write } from "./core.js";

export type Decision = Pick<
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

export const readDecision = (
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
export const resolveAnswer = (
  approval: Approval,
  decision: Decision,
): Decision => {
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

export const OPTIONS = {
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
export const confirmed = (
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

export const notConfirmed = (context: CommandContext): number =>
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
export const decide = (context: CommandContext, input: DecisionInput) => {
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
export const runDecision = (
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
