import type { AnswerOption } from "../../..";

/** One question of a request that asks up to four, or one that takes more than one option. */
export type AskedQuestion = {
  readonly header?: string;
  /** Whether the person may pick more than one option. */
  readonly multiSelect: boolean;
  /** The answers on offer; none asks for the person's own words alone. */
  readonly options: readonly AnswerOption[];
  readonly question: string;
};

/** The pick that stands for the person's own words. */
export const OTHER = "other";

/** Each question's picks, by its place in the request: option ids and `OTHER`. */
export type Picks = readonly ReadonlySet<string>[];

/**
 * The picks after the person picks `id` for question `index`: it replaces
 * the pick of a question that takes one answer, and toggles in one that
 * takes more than one. `keep` picks without toggling off, as typing does.
 */
export const pickedOf = (
  picks: Picks,
  question: { readonly index: number; readonly multiSelect: boolean },
  { id, keep = false }: { readonly id: string; readonly keep?: boolean },
): Picks =>
  picks.map((chosen, index) => {
    if (index !== question.index) return chosen;
    if (!question.multiSelect) return new Set([id]);
    if (!chosen.has(id)) return new Set([...chosen, id]);
    return keep ? chosen : new Set([...chosen].filter((pick) => pick !== id));
  });

/**
 * Each question's answer in order: the labels picked, then the person's own
 * words when they picked them and typed some. None until every question
 * has an answer.
 */
export const answersOf = (
  questions: readonly AskedQuestion[],
  picks: Picks,
  typed: readonly string[],
): readonly (readonly string[])[] | undefined => {
  const answers = questions.map((question, index) => {
    const chosen = picks[index] ?? new Set<string>();
    const own = (typed[index] ?? "").trim();
    return [
      ...question.options
        .filter(({ id }) => chosen.has(id))
        .map(({ label }) => label),
      ...(chosen.has(OTHER) && own !== "" ? [own] : []),
    ];
  });
  return answers.every((answer) => answer.length > 0) ? answers : undefined;
};
