import type { Machine, Picker } from "../../../..";
import {
  AUTO,
  effortLabel,
  effortsFor,
  executorIn,
  machineIn,
  modelFactsOf,
  modelNameOf,
  modelProblem,
  permissionLabel,
  type PickerChoice,
  type PickerExecutorOffer,
  type PickerOffer,
  type PickerSummary,
  SANDBOX,
  unavailableReason,
} from "../offer";

const nonEmpty = (value: string | undefined) =>
  value === undefined || value === "" ? undefined : value;

/** Whether a new Session can start on the executor now: the Node names no reason it cannot. */
const startable = ({ unavailable }: PickerExecutorOffer) =>
  unavailable === undefined;

/**
 * The picker's starting selection. An absent executor reads as the first one
 * a new Session can start on (signed in, installed), else the first offered;
 * `machine` is the one a started Session runs on. A Session the Node runs
 * with host authority carries that and its permission mode, as the Node says.
 */
export const choiceOf = (
  picker: Picker,
  options: PickerOffer | undefined,
  machine?: Machine,
): PickerChoice => {
  const effort = nonEmpty(picker.effort);
  const model = nonEmpty(picker.model);
  const permission = nonEmpty(picker.permission);
  return {
    ...(picker.containment === "none"
      ? {
          containment: "none" as const,
          ...(permission === undefined ? {} : { permission }),
        }
      : {}),
    ...(effort === undefined ? {} : { effort }),
    executor:
      picker.executor ??
      (options?.executors.find(startable) ?? options?.executors[0])?.id ??
      "",
    ...(machine === undefined ? {} : { machine: machine.id }),
    ...(model === undefined ? {} : { model }),
  };
};

const AUTO_NAME = "Auto";

/** The machine segment of the summary: its name, or Auto; absent when the data offers no machines. */
const machineNameOf = (
  options: PickerOffer | undefined,
  id: string | undefined,
): string | undefined => {
  if (options?.machines === undefined) return undefined;
  if (id === undefined || id === AUTO) return AUTO_NAME;
  return machineIn(options, id)?.name ?? id;
};

/** The choice runs with host authority, outside the Maia sandbox: the Node says so, or a new Session picked a vendor mode. */
const onHost = (choice: PickerChoice): boolean =>
  choice.containment === "none" ||
  (choice.checkout !== "worktree" &&
    choice.permission !== undefined &&
    choice.permission !== SANDBOX);

/** A host Session the Node runs with no permission mode passes none: its vendor's default. */
const VENDOR_DEFAULT = "Vendor default";

/** What a Session names when it runs its CLI's own model, so the chip always names a model. */
const DEFAULT_MODEL_SUMMARY = "Default model";

/** What the chip names when a Session names no effort and the Node names no default level. */
export const DEFAULT_EFFORT_SUMMARY = "Default effort";

/** The summary's model by name: the one the choice names, else the CLI's own when the executor takes any model. */
const modelSummaryOf = (
  model: string | undefined,
  executor: PickerExecutorOffer | undefined,
) => {
  if (model !== undefined) return { model: modelNameOf(executor, model) };
  return executor?.anyModel === true ? { model: DEFAULT_MODEL_SUMMARY } : {};
};

/**
 * The summary's effort: the level the choice names, else the level the
 * model runs by default as the Node says, else a mark that the vendor's
 * default runs where the model takes a level at all.
 */
const effortSummaryOf = (
  choice: PickerChoice,
  executor: PickerExecutorOffer | undefined,
): Pick<PickerSummary, "effort" | "vendorEffort"> => {
  const effort =
    choice.effort ?? modelFactsOf(executor, choice.model)?.defaultEffort;
  if (effort !== undefined) return { effort: effortLabel(effort) };
  return effortsFor(executor, choice.model).length > 0
    ? { vendorEffort: true }
    : {};
};

/** What the chip and the header's meta line show. */
export const summaryOf = (
  choice: PickerChoice,
  options?: PickerOffer,
): PickerSummary => {
  const executor =
    options === undefined ? undefined : executorIn(options, choice.executor);
  const machine = machineNameOf(options, choice.machine);
  const host = onHost(choice);
  return {
    ...effortSummaryOf(choice, executor),
    executor: executor?.label ?? choice.executor,
    executorId: choice.executor,
    ...(host
      ? {
          hostMode:
            choice.permission === undefined
              ? VENDOR_DEFAULT
              : permissionLabel(choice.permission),
        }
      : {}),
    ...(machine === undefined ? {} : { machine }),
    ...modelSummaryOf(choice.model, executor),
  };
};

/**
 * `studio-mac · Claude Code · Model L · Medium`, for the header's meta line.
 * A header that shows the machine as a chip passes `machine: false`.
 */
export const metaOf = (
  summary: PickerSummary,
  options: { readonly machine?: boolean } = {},
): string =>
  [
    options.machine === false ? undefined : summary.machine,
    summary.executor,
    summary.model,
    summary.effort,
  ]
    .filter((part) => part !== undefined && part !== "")
    .join(" · ");

/**
 * The chip's words: the model by name and the effort, `Opus · High`; the
 * executor's name when the Session offers neither.
 */
export const chipLabelOf = (summary: PickerSummary): string =>
  [
    summary.model,
    summary.effort ??
      (summary.vendorEffort === true ? DEFAULT_EFFORT_SUMMARY : undefined),
  ]
    .filter((part) => part !== undefined && part !== "")
    .join(" · ") || summary.executor;

/**
 * Why a new Session cannot start on the choice, in one line that names the
 * executor ("Claude Code: Signed out"), or that the Node offers none; none
 * when it can start. The composer holds the send while there is one.
 */
export const startProblemOf = (
  choice: PickerChoice,
  options: PickerOffer,
): string | undefined => {
  const executor = executorIn(options, choice.executor);
  if (executor === undefined)
    return options.executors.length === 0
      ? "No executor is set up on this Node"
      : undefined;
  const reason = unavailableReason(
    executor,
    machineIn(options, choice.machine),
  );
  if (reason !== undefined) return `${executor.label}: ${reason}`;
  const problem =
    executor.anyModel === true ? modelProblem(choice.model) : undefined;
  return problem === undefined ? undefined : `Model: ${problem}`;
};
