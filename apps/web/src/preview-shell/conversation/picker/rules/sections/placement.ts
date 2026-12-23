import type { Machine } from "../../../..";
import type { PickerCheckout } from "../../worktree";
import {
  AUTO,
  executorIn,
  FIXED_NOTE,
  MACHINE_FIXED_NOTE,
  machineIn,
  NEW_SESSION_WITH,
  type PickerChoice,
  type PickerExecutorOffer,
  type PickerItem,
  type PickerMachineOffer,
  type PickerOffer,
  type PickerPhase,
  type PickerSection,
  unavailableReason,
} from "../offer";

const AUTO_ITEM_LABEL = "Auto (best available)";

const CHECKOUT_LABELS: Readonly<Record<PickerCheckout, string>> = {
  local: "This checkout",
  worktree: "New worktree",
};

/** An executor item; the picker disables one no new Session can start on and says why. */
const itemOf = (
  executor: PickerExecutorOffer,
  checked: boolean,
  on?: Machine,
): PickerItem => {
  const reason = unavailableReason(executor, on);
  const lacks = on !== undefined && !on.executors.includes(executor.id);
  const line = reason ?? executor.status?.label;
  const tone = lacks ? "broken" : executor.status?.tone;
  return {
    checked,
    disabled: reason !== undefined,
    executorId: executor.id,
    label: executor.label,
    ...(line === undefined ? {} : { reason: line }),
    ...(tone === undefined ? {} : { tone }),
    value: executor.id,
  };
};

/** A started Session's executor: the one it runs on, fixed, and the others it can start a new Session on. */
const fixedExecutorSection = (
  options: PickerOffer,
  choice: PickerChoice,
): PickerSection => {
  const current = executorIn(options, choice.executor);
  return {
    id: "executor",
    items: [
      {
        checked: true,
        disabled: true,
        executorId: choice.executor,
        label: current?.label ?? choice.executor,
        value: choice.executor,
      },
    ],
    label: "Executor",
    note: FIXED_NOTE,
    switches: {
      items: options.executors
        .filter((executor) => executor.id !== choice.executor)
        .map((executor) => itemOf(executor, false)),
      label: NEW_SESSION_WITH,
    },
  };
};

export const executorSection = (
  options: PickerOffer,
  choice: PickerChoice,
  phase: PickerPhase,
): PickerSection =>
  phase === "new"
    ? {
        id: "executor",
        items: options.executors.map((executor) =>
          itemOf(
            executor,
            executor.id === choice.executor,
            machineIn(options, choice.machine),
          ),
        ),
        label: "Executor",
      }
    : fixedExecutorSection(options, choice);

const machineItem = (
  machine: PickerMachineOffer,
  checked: boolean,
): PickerItem => {
  const reason = machine.online
    ? machine.reason
    : (machine.reason ?? "Offline");
  return {
    checked,
    disabled: reason !== undefined,
    label: machine.name,
    machine,
    ...(reason === undefined ? {} : { reason }),
    value: machine.id,
  };
};

/** A started Session's machine: fixed, with the CLI line that moves it. */
const fixedMachineSection = (
  options: PickerOffer,
  machineId: string,
): PickerSection => {
  const current = machineIn(options, machineId);
  return {
    id: "machine",
    items: [
      current === undefined
        ? { checked: true, disabled: true, label: machineId, value: machineId }
        : { ...machineItem(current, true), disabled: true },
    ],
    label: "Machine",
    note: MACHINE_FIXED_NOTE,
  };
};

/**
 * Where the Session runs. A new Session picks a machine or leaves it to Auto;
 * a started Session shows its own. No machines in the data, or a started
 * Session that names none, hide the section.
 */
export const machineSection = (
  options: PickerOffer,
  choice: PickerChoice,
  phase: PickerPhase,
): PickerSection | undefined => {
  const machines = options.machines ?? [];
  if (machines.length === 0) return undefined;
  if (phase === "started")
    return choice.machine === undefined
      ? undefined
      : fixedMachineSection(options, choice.machine);
  const auto = choice.machine === undefined || choice.machine === AUTO;
  return {
    id: "machine",
    items: [
      { checked: auto, disabled: false, label: AUTO_ITEM_LABEL, value: AUTO },
      ...machines.map((machine) =>
        machineItem(machine, machine.id === choice.machine),
      ),
    ],
    label: "Machine",
  };
};

/** Where a new normal Session works; an offer without worktrees (an Agent's chat), or a started Session, shows none. */
export const checkoutSection = (
  options: PickerOffer,
  choice: PickerChoice,
  phase: PickerPhase,
): PickerSection | undefined => {
  if (phase === "started" || options.worktrees !== true) return undefined;
  const current = choice.checkout ?? "local";
  return {
    id: "checkout",
    items: (["local", "worktree"] as const).map((value) => ({
      checked: value === current,
      disabled: false,
      label: CHECKOUT_LABELS[value],
      ...(value === "worktree"
        ? { reason: "Its own branch and folder, in the Maia sandbox" }
        : {}),
      value,
    })),
    label: "Run in",
  };
};

/**
 * The other executors a new Session's first message can also start on,
 * each in its own worktree, where the offer has worktrees. An executor
 * no Session can start on stays listed, disabled with the reason.
 */
export const fanOutSection = (
  options: PickerOffer,
  choice: PickerChoice,
  phase: PickerPhase,
): PickerSection | undefined => {
  if (phase === "started" || options.worktrees !== true) return undefined;
  const others = options.executors.filter(({ id }) => id !== choice.executor);
  if (others.length === 0) return undefined;
  const chosen = new Set(choice.fanOut);
  const on = machineIn(options, choice.machine);
  return {
    id: "fanOut",
    items: others.map((executor) =>
      itemOf(executor, chosen.has(executor.id), on),
    ),
    label: "Also run on",
    note: "Each one in its own worktree",
  };
};
