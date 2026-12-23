import {
  DEFAULT_MODEL,
  effortsFor,
  executorIn,
  machineIn,
  MODEL_DEFAULT_EFFORT,
  type PickerChange,
  type PickerChoice,
  type PickerOffer,
  SANDBOX,
} from "../offer";

const DEFAULT_EFFORT = "medium";

const effortFor = (
  levels: readonly string[],
  current: string | undefined,
): string | undefined => {
  if (current !== undefined && levels.includes(current)) return current;
  return levels.includes(DEFAULT_EFFORT) ? DEFAULT_EFFORT : levels[0];
};

/**
 * A new executor takes its first model and keeps the effort when it defines
 * that level, else falls back to `medium` or its first. A permission mode
 * belongs to one executor kind, so it falls back to the sandbox; the
 * machine, checkout and worktree fields stay.
 */
const withExecutor = (
  choice: PickerChoice,
  options: PickerOffer,
  id: string,
): PickerChoice => {
  const next = executorIn(options, id);
  const effort = effortFor(next?.efforts ?? [], choice.effort);
  const model = next?.anyModel === true ? undefined : next?.models[0];
  const permission =
    choice.permission !== undefined &&
    (next?.permissions ?? []).includes(choice.permission)
      ? choice.permission
      : undefined;
  const {
    effort: _effort,
    executor: _executor,
    model: _model,
    permission: _permission,
    ...kept
  } = choice;
  return {
    ...kept,
    ...(effort === undefined ? {} : { effort }),
    executor: id,
    ...(model === undefined ? {} : { model }),
    ...(permission === undefined ? {} : { permission }),
  };
};

/** A machine, or Auto; an executor the machine lacks gives way to the first one it has. */
const withMachine = (
  choice: PickerChoice,
  options: PickerOffer,
  id: string,
): PickerChoice => {
  const next = { ...choice, machine: id };
  const on = machineIn(options, id);
  if (on === undefined || on.executors.includes(choice.executor)) return next;
  const first = options.executors.find((executor) =>
    on.executors.includes(executor.id),
  );
  return first === undefined ? next : withExecutor(next, options, first.id);
};

/** The choice without `ids` among its fan-out; an empty fan-out leaves. */
const withoutFanOut = (
  choice: PickerChoice,
  drop: (id: string) => boolean,
): PickerChoice => {
  const { fanOut, ...rest } = choice;
  const kept = (fanOut ?? []).filter((id) => !drop(id));
  return kept.length === 0 ? rest : { ...rest, fanOut: kept };
};

/** Adds or removes one value of a set the choice holds; an empty set leaves. */
const toggled = (
  choice: PickerChoice,
  key: "mcpServers" | "tools",
  value: string,
): PickerChoice => {
  const { [key]: before = [], ...rest } = choice;
  const after = before.includes(value)
    ? before.filter((each) => each !== value)
    : [...before, value];
  return after.length === 0 ? rest : { ...rest, [key]: after };
};

/** Adds or removes one fan-out executor; any fan-out runs every Session in a worktree. */
const withFanOut = (choice: PickerChoice, id: string): PickerChoice => {
  if (choice.fanOut?.includes(id) === true)
    return withoutFanOut(choice, (each) => each === id);
  return {
    ...withPermission(choice, SANDBOX),
    checkout: "worktree",
    fanOut: [...(choice.fanOut ?? []), id],
  };
};

const withPermission = (choice: PickerChoice, value: string): PickerChoice => {
  if (value !== SANDBOX) {
    const { mcpServers: _dropped, ...rest } = choice;
    return { ...rest, permission: value };
  }
  const { permission: _dropped, ...rest } = choice;
  return rest;
};

/** A worktree drops host authority; this checkout drops any fan-out, which needs worktrees. */
const withCheckout = (choice: PickerChoice, value: string): PickerChoice =>
  value === "worktree"
    ? { ...withPermission(choice, SANDBOX), checkout: "worktree" }
    : { ...withoutFanOut(choice, () => true), checkout: "local" };

/** A typed worktree field; an empty one clears it. */
const withTyped = (
  choice: PickerChoice,
  kind: "baseRef" | "branch",
  value: string,
): PickerChoice => {
  const { [kind]: _cleared, ...rest } = choice;
  return value === "" ? rest : { ...rest, [kind]: value };
};

const pickHarness = (
  choice: PickerChoice,
  options: PickerOffer,
  executor: string,
) =>
  withoutFanOut(
    withExecutor(choice, options, executor),
    (id) => id === executor,
  );

/**
 * A model, or Default, which names none. An effort the new model does not
 * take leaves, so the model runs its own default level.
 */
const withModel = (
  choice: PickerChoice,
  options: PickerOffer,
  { executor, value }: PickerChange,
) => {
  const target =
    executor === undefined || executor === choice.executor
      ? choice
      : pickHarness(choice, options, executor);
  const { effort, model: _model, ...kept } = target;
  const model = value === DEFAULT_MODEL ? undefined : value;
  const levels = effortsFor(executorIn(options, target.executor), model);
  return {
    ...kept,
    ...(effort !== undefined && levels.includes(effort) ? { effort } : {}),
    ...(model === undefined ? {} : { model }),
  };
};

const withEffort = (choice: PickerChoice, value: string): PickerChoice => {
  const { effort: _effort, ...rest } = choice;
  return value === MODEL_DEFAULT_EFFORT ? rest : { ...rest, effort: value };
};

/** Adds or removes one value of a section that takes a set. */
const withSet = (
  choice: PickerChoice,
  kind: "fanOut" | "mcp" | "tools",
  value: string,
): PickerChoice => {
  if (kind === "fanOut") return withFanOut(choice, value);
  return toggled(choice, kind === "mcp" ? "mcpServers" : "tools", value);
};

/** Applies one change; see `withExecutor` and `withMachine` for what a new executor or machine brings along. */
export const choose = (
  choice: PickerChoice,
  options: PickerOffer,
  change: PickerChange,
): PickerChoice => {
  const { kind, value } = change;
  switch (kind) {
    case "baseRef":
    case "branch":
      return withTyped(choice, kind, value);
    case "checkout":
      return withCheckout(choice, value);
    case "effort":
      return withEffort(choice, value);
    case "executor":
      return pickHarness(choice, options, value);
    case "fanOut":
    case "mcp":
    case "tools":
      return withSet(choice, kind, value);
    case "machine":
      return withMachine(choice, options, value);
    case "model":
      return withModel(choice, options, change);
    case "permission":
      return withPermission(choice, value);
  }
};
