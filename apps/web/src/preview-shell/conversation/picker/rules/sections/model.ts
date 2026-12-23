import { EXECUTOR_IDS } from "@maiaos/protocol";

import {
  DEFAULT_MODEL,
  effortLabel,
  effortsFor,
  FIXED_NOTE,
  MODEL_DEFAULT_EFFORT,
  modelFactsOf,
  modelNameOf,
  modelProblem,
  NEW_ONLY_NOTE,
  NEW_SESSION_WITH,
  NEXT_TURN_NOTE,
  type PickerChoice,
  type PickerExecutorOffer,
  type PickerItem,
  type PickerPhase,
  type PickerSection,
} from "../offer";

type ValueItemsInput = {
  readonly current?: string;
  readonly disabled: boolean;
  readonly label: (value: string) => string;
  readonly values: readonly string[];
};

/** Items for a list of values; a current value outside the list leads it, so the selection stays visible. */
const valueItems = ({
  current,
  disabled,
  label,
  values,
}: ValueItemsInput): readonly PickerItem[] =>
  (current === undefined || values.includes(current)
    ? values
    : [current, ...values]
  ).map((value) => ({
    checked: value === current,
    disabled,
    label: label(value),
    value,
  }));

/**
 * A started Session's model: the one it runs, fixed, and the others a new
 * Session can carry this conversation to. Default is no model to switch to.
 */
const fixedModelSection = ({
  current,
  label,
  values,
}: {
  readonly current?: string;
  readonly label: (value: string) => string;
  readonly values: readonly string[];
}): PickerSection => ({
  id: "model",
  items:
    current === undefined
      ? []
      : valueItems({ current, disabled: true, label, values: [current] }),
  label: "Model",
  note: FIXED_NOTE,
  switches: {
    items: valueItems({
      disabled: false,
      label,
      values: values.filter(
        (value) => value !== current && value !== DEFAULT_MODEL,
      ),
    }),
    label: NEW_SESSION_WITH,
  },
});

const valueSection = (
  id: "effort" | "model",
  input: {
    readonly changeable: boolean;
    readonly current?: string;
    readonly label: (value: string) => string;
    readonly phase: PickerPhase;
    readonly values: readonly string[];
  },
): PickerSection | undefined => {
  if (input.values.length === 0) return undefined;
  const started = input.phase === "started";
  const locked = started && !input.changeable;
  if (locked && id === "model") return fixedModelSection(input);
  // A running Session takes a model by name: Default, the vendor's own, is no change to send.
  const values =
    started && id === "model"
      ? input.values.filter(
          (value) => value !== DEFAULT_MODEL || value === input.current,
        )
      : input.values;
  const note = started ? (locked ? NEW_ONLY_NOTE : NEXT_TURN_NOTE) : undefined;
  return {
    id,
    items: valueItems({ ...input, disabled: locked, values }),
    label: id === "model" ? "Model" : "Effort",
    ...(note === undefined ? {} : { note }),
  };
};

/** A new Session's Other model field: the typed model, when the list lacks it. */
const otherOf = (
  executor: PickerExecutorOffer | undefined,
  model: string | undefined,
): PickerSection["other"] => {
  const typed =
    model === undefined || (executor?.models ?? []).includes(model)
      ? ""
      : model;
  const problem = modelProblem(model);
  return { ...(problem === undefined ? {} : { problem }), value: typed };
};

/** The Model section, with Other model on a new Session of a vendor CLI. */
export const modelSection = (
  executor: PickerExecutorOffer | undefined,
  input: {
    readonly changeable: boolean;
    readonly model?: string;
    readonly phase: PickerPhase;
  },
): PickerSection | undefined => {
  const section = valueSection("model", {
    changeable: input.changeable,
    phase: input.phase,
    ...modelValues(executor, input.model),
  });
  return section === undefined ||
    input.phase !== "new" ||
    executor?.anyModel !== true
    ? section
    : { ...section, other: otherOf(executor, input.model) };
};

/** The Model section's values: a vendor CLI's start with Default, the model it runs when a Session names none. */
const modelValues = (
  executor: PickerExecutorOffer | undefined,
  model: string | undefined,
) => {
  const anyModel = executor?.anyModel === true;
  return {
    current: model ?? (anyModel ? DEFAULT_MODEL : undefined),
    label: (value: string) => modelNameOf(executor, value),
    values: [...(anyModel ? [DEFAULT_MODEL] : []), ...(executor?.models ?? [])],
  };
};

/** The level the Node says a model runs when a Session names none: its item reads "Default". */
export const DEFAULT_EFFORT_NOTE = "Default";

const markDefaultEffort = (
  section: PickerSection | undefined,
  fallback: string | undefined,
): PickerSection | undefined =>
  section === undefined || fallback === undefined
    ? section
    : {
        ...section,
        items: section.items.map((item) =>
          item.value === fallback
            ? { ...item, reason: DEFAULT_EFFORT_NOTE }
            : item,
        ),
      };

/**
 * The Effort section: the levels the chosen model takes. With no level
 * chosen, the model's default level as the Node says shows as picked; that
 * level's item reads "Default" either way.
 */
export const effortSection = (
  executor: PickerExecutorOffer | undefined,
  choice: PickerChoice,
  input: { readonly changeable: boolean; readonly phase: PickerPhase },
): PickerSection | undefined => {
  const fallback = modelFactsOf(executor, choice.model)?.defaultEffort;
  const levels = effortsFor(executor, choice.model);
  const canClear =
    input.phase === "started" &&
    input.changeable &&
    (fallback !== undefined ||
      choice.executor === EXECUTOR_IDS.claudeCode ||
      choice.executor === EXECUTOR_IDS.codex);
  const section = valueSection("effort", {
    ...input,
    current: choice.effort ?? (canClear ? MODEL_DEFAULT_EFFORT : fallback),
    label: (value) =>
      value === MODEL_DEFAULT_EFFORT ? "Use model default" : effortLabel(value),
    values: [...(canClear ? [MODEL_DEFAULT_EFFORT] : []), ...levels],
  });
  return markDefaultEffort(section, fallback);
};
