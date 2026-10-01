import type {
  Interaction,
  InteractionAnswer,
} from "@maiaos/client-core/interaction";

export type InteractionDrafts = ReadonlyMap<string, InteractionAnswer>;
export const draftFor = (
  drafts: InteractionDrafts,
  item: Pick<Interaction, "interactionId" | "kind">,
): InteractionAnswer =>
  drafts.get(item.interactionId) ??
  (item.kind === "question"
    ? { kind: "text", value: "" }
    : { kind: "selection", optionIds: [] });
export const updateDraft = (
  drafts: InteractionDrafts,
  id: string,
  answer: InteractionAnswer,
): InteractionDrafts => {
  if (!drafts.has(id) && drafts.size >= 8) return drafts;
  return new Map(drafts).set(id, answer);
};
export const toggleOption = (
  answer: InteractionAnswer,
  optionId: string,
): InteractionAnswer =>
  answer.kind === "selection"
    ? {
        kind: "selection",
        optionIds: answer.optionIds.includes(optionId)
          ? answer.optionIds.filter((id) => id !== optionId)
          : [...answer.optionIds, optionId].slice(0, 8),
      }
    : answer;
export const hasDraft = (answer: InteractionAnswer) =>
  answer.kind === "text"
    ? answer.value.length > 0
    : answer.optionIds.length > 0;
