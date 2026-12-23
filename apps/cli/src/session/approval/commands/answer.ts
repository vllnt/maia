import type { Approval } from "@maiaos/sdk";

import {
  CliArgumentError,
  type CommandContext,
  parseOptions,
  reportError,
  requirePositionals,
} from "../../../command-line/index.js";

import { requirePerson } from "./core.js";
import type { Decision } from "./decision.js";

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
export const decisionFor = (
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
export const statusUnreadable = (context: CommandContext): number =>
  reportError(
    {
      code: "invalid_argument",
      message: "The Session's status is unknown; no answer was sent.",
      retryable: false,
    },
    context,
  );

export const parseAnswer = (tokens: readonly string[]) => {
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
