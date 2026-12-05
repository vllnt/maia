import { MAX_APPROVAL_QUESTIONS } from "@maiaos/protocol";
import { Schema } from "effect";

import {
  firstQuestionFields,
  questionHeaderOf,
  questionOptionsOf,
  type WorkerApprovalAsk,
  type WorkerApprovalOutcome,
} from "../../conversation/index.js";

/**
 * The approval policy of a coding worker that a person can answer, as a
 * Codex config override (the app-server refuses a granular policy on
 * `thread/start` from a client without its experimental API). Codex runs an approved
 * escalation with every path the Maia profile denies still denied, reads and
 * writes alike (observed with Codex 0.160), so approving one changes nothing.
 * Codex refuses escalations, patches outside the worktree, rule prompts and
 * permission requests itself and tells the worker why; its questions reach a
 * person.
 */
export const CODEX_CODING_APPROVAL_POLICY =
  "approval_policy={granular={mcp_elicitations=false,request_permissions=false,rules=false,sandbox_approval=false,skill_approval=false}}";

/** Every other worker never asks. */
export const CODEX_NEVER_APPROVAL_POLICY = 'approval_policy="never"';

/** The app-server request Maia holds for a person; it declines any other. */
export const CODEX_QUESTION_METHOD = "item/tool/requestUserInput";

const decodeQuestions = (value: unknown) => {
  const decoded = Schema.decodeUnknownOption(
    Schema.Struct({
      questions: Schema.Array(
        Schema.Struct({
          header: Schema.String,
          id: Schema.String,
          isSecret: Schema.optional(Schema.Boolean),
          options: Schema.optional(
            Schema.NullOr(
              Schema.Array(
                Schema.Struct({
                  description: Schema.optional(Schema.String),
                  label: Schema.String,
                }),
              ),
            ),
          ),
          question: Schema.String,
        }),
      ),
    }),
  )(value);
  return decoded._tag === "Some" ? decoded.value.questions : undefined;
};

type AskBase = Pick<
  WorkerApprovalAsk,
  "executor" | "sessionId" | "turnId" | "workspaceId"
>;

/**
 * What Maia asks a person for a worker's questions: up to four, each with
 * its header, options and their descriptions; nothing, to decline a batch
 * that holds a secret question or more than four.
 */
export const codexQuestionAsk = (
  parameters: unknown,
  base: AskBase,
): undefined | WorkerApprovalAsk => {
  const asked = decodeQuestions(parameters);
  if (
    asked === undefined ||
    asked.length === 0 ||
    asked.length > MAX_APPROVAL_QUESTIONS ||
    asked.some(({ isSecret }) => isSecret === true)
  )
    return;
  const questions = asked.map((question) => ({
    ...questionHeaderOf(question.header),
    ...questionOptionsOf(question.options ?? []),
    question: question.question,
  }));
  return {
    ...base,
    forSessionOffered: false,
    kind: "question",
    ...firstQuestionFields(questions),
    questions,
  };
};

/** The app-server answer for a person's reply; anything else answers nothing. */
export const codexQuestionResult = (
  parameters: unknown,
  outcome?: WorkerApprovalOutcome,
): unknown => {
  const ids = decodeQuestions(parameters)?.map(({ id }) => id) ?? [];
  if (outcome?.decision !== "answer") return { answers: {} };
  const answers = outcome.answers ?? [[outcome.answer]];
  return {
    answers: Object.fromEntries(
      ids.flatMap((id, index) => {
        const answer = answers[index];
        return answer === undefined ? [] : [[id, { answers: answer }]];
      }),
    ),
  };
};
