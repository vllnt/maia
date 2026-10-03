import { Schema } from "effect";

import type {
  WorkerApprovalAsk,
  WorkerApprovalOutcome,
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
              Schema.Array(Schema.Struct({ label: Schema.String })),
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
 * What Maia asks a person for a worker's question: one plain question, or
 * nothing to decline a secret question or a batch of them.
 */
export const codexQuestionAsk = (
  parameters: unknown,
  base: AskBase,
): undefined | WorkerApprovalAsk => {
  const questions = decodeQuestions(parameters);
  const question = questions?.[0];
  if (
    questions?.length !== 1 ||
    question === undefined ||
    question.isSecret === true
  )
    return;
  const options = (question.options ?? []).map((option, index) => ({
    label: option.label,
    optionId: `option_${String(index + 1)}`,
  }));
  return {
    ...base,
    forSessionOffered: false,
    kind: "question",
    ...(options.length >= 2 && options.length <= 8 ? { options } : {}),
    summary: `${question.header}\n${question.question}`,
  };
};

/** The app-server answer for a person's reply; anything else answers nothing. */
export const codexQuestionResult = (
  parameters: unknown,
  outcome?: WorkerApprovalOutcome,
): unknown => {
  const id = decodeQuestions(parameters)?.[0]?.id;
  return outcome?.decision === "answer" && id !== undefined
    ? { answers: { [id]: { answers: [outcome.answer] } } }
    : { answers: {} };
};
