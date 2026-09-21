import { createHash } from "node:crypto";

import type { Interaction, InteractionAnswer } from "@maiaos/protocol";

import type { InteractionMutationRequest } from "./contract.js";
import { nullValue } from "./contract.js";

const hash = (value: readonly unknown[]): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const answerValue = (answer: InteractionAnswer) =>
  answer.kind === "text"
    ? [answer.kind, answer.value]
    : [answer.kind, answer.optionIds];
const canonicalInput = (
  request: InteractionMutationRequest,
): readonly unknown[] => {
  const input = request.parameters;
  if (request.method === "interaction.create") {
    const value = request.parameters;
    return [
      value.commandId,
      value.projectId,
      value.sessionId,
      value.expectedSessionRevision,
      value.origin.kind,
      value.kind,
      value.subject,
      value.body,
      value.expiresAt ?? nullValue,
      value.kind === "selection"
        ? value.options.map((option) => [option.optionId, option.label])
        : nullValue,
    ];
  }
  return [
    input.commandId,
    request.parameters.interactionId,
    request.parameters.expectedRevision,
    request.method === "interaction.respond"
      ? answerValue(request.parameters.answer)
      : nullValue,
  ];
};
export const interactionCommandIdentity = (
  actorId: string,
  request: InteractionMutationRequest,
) => ({
  actorId,
  commandId: request.parameters.commandId,
  method: request.method,
  requestDigest: hash([
    "maia.interaction/command/v1",
    actorId,
    request.method,
    canonicalInput(request),
  ]),
});
type FrozenAnswerSchema =
  | Pick<
      Extract<Interaction, { readonly kind: "selection" }>,
      "kind" | "options"
    >
  | { readonly kind: "question" };
export const frozenAnswerSchemaDigest = (input: FrozenAnswerSchema): string =>
  `sha256:${hash([
    "maia.interaction/answer/v1",
    input.kind,
    input.kind === "selection"
      ? input.options.map((option) => [option.optionId, option.label])
      : 16 * 1024,
  ])}`;
export const interactionResponseDigest = (
  interactionId: string,
  answer: InteractionAnswer,
): string =>
  `sha256:${hash(["maia.interaction/response/v1", interactionId, answerValue(answer)])}`;
