import type { StatusTone, StatusWords } from "@maiaos/client-core/status-tone";
import {
  connectionModelIdSchema,
  EXECUTOR_IDS,
  isVendorExecutorId,
  SESSION_EFFORT_LEVELS,
  SESSION_PERMISSION_MODES,
  SESSION_TOOL_GROUP_IDS,
  type SessionCreateParameters,
  type SessionToolGroup,
} from "@maiaos/protocol";

import type {
  Machine,
  Picker,
  PickerExecutor,
  PickerOptions,
  SwitchTarget,
} from "../..";
import type { ConversationRef, SessionCreateFields } from "../../frame";

import {
  type PickerCheckout,
  type WorktreeChoice,
  worktreeRequestOf,
} from "./worktree";

/** What the picker has selected: protocol values, not labels. */
export type PickerChoice = WorktreeChoice & {
  /** Absent reads as this checkout. */
  readonly checkout?: PickerCheckout;
  /** A started Session the Node runs with host authority: read from the Node, never chosen here. */
  readonly containment?: "none";
  readonly effort?: string;
  readonly executor: string;
  /**
   * The other executors the same first message also starts on, each in a
   * worktree of its own; absent or empty starts one Session.
   */
  readonly fanOut?: readonly string[];
  /** The machine's id; absent reads as Auto (the best available). */
  readonly machine?: string;
  /** The registered MCP servers a new Claude Code or Codex Session starts with, by name. */
  readonly mcpServers?: readonly string[];
  readonly model?: string;
  /** A vendor permission mode, run with host authority; absent keeps the Maia sandbox. */
  readonly permission?: string;
  /** The tool groups a new Session starts with; absent or empty leaves the Node's own set. */
  readonly tools?: readonly string[];
};

/** An executor as the Node offers it: the account a Session uses, why none can start now, and its permission modes. */
export type PickerExecutorOffer = PickerExecutor & {
  /** The Connection a new Session uses; a model needs one (`session.create`). */
  readonly connectionId?: string;
  /** A Connection (an AI gateway) stands for the executor: `session.create` names the Connection, not an executor kind. */
  readonly connectionOnly?: boolean;
  /** The vendor permission modes the protocol defines for it; empty or absent hides the Permission section. */
  readonly permissions?: readonly string[];
  /** Where its CLI stands with Maia (`connection.detect`): absent when the Node did not say. */
  readonly status?: StatusWords;
  /** Why no new Session can start on it now (signed out, not installed, usage limit), in one short line. */
  readonly unavailable?: string;
};

/** A machine as the Node offers it, with why it cannot take a Session now. */
export type PickerMachineOffer = Machine & {
  /** The Node reports no load for it (G12): the picker shows none rather than a figure. */
  readonly loadUnknown?: boolean;
  /** Why it cannot take a Session (installing, failed, no placement), in one short line; absent and offline reads "Offline". */
  readonly reason?: string;
};

/** What the picker offers: the shell's options, widened with what the Node says about each choice. */
export type PickerOffer = Omit<PickerOptions, "executors" | "machines"> & {
  readonly accountModels?: ReadonlyMap<
    string,
    Pick<PickerExecutorOffer, "modelFacts" | "models">
  >;
  readonly executors: readonly PickerExecutorOffer[];
  readonly machines?: readonly PickerMachineOffer[];
  /** New Sessions may start in a new worktree; absent hides the Checkout section. */
  readonly worktrees?: boolean;
};

/** A new Session's draft switches all three freely; a Session the Node holds keeps its executor. */
export type PickerPhase = "new" | "started";

/** Which of `model` and `effort` a started Session lets the person change. */
export type Changeable = NonNullable<Picker["changeable"]>;

export type PickerItem = {
  readonly checked: boolean;
  readonly disabled: boolean;
  /** The protocol executor id of an executor item, for its icon. */
  readonly executorId?: string;
  readonly label: string;
  /** A vendor mode run with host authority: picking it leaves the Maia sandbox, so the picker asks first. */
  readonly leavesSandbox?: true;
  /** What a machine item shows: online state, load and executors. */
  readonly machine?: PickerMachineOffer;
  /** Why the person cannot pick the item, or its executor's status, in one short line. */
  readonly reason?: string;
  /** The colour of an executor's line: its status tone, red when the machine lacks it. */
  readonly tone?: StatusTone;
  readonly value: string;
};

export type PickerSectionId =
  | "checkout"
  | "effort"
  | "executor"
  | "fanOut"
  | "machine"
  | "mcp"
  | "model"
  | "permission"
  | "tools";

export type PickerSection = {
  readonly id: PickerSectionId;
  readonly items: readonly PickerItem[];
  readonly label: string;
  /** The one-line reason the items cannot change. */
  readonly note?: string;
  /**
   * A new Session's Other model field, for a vendor CLI: the typed model the
   * list lacks (empty while the person picks a listed one or Default), and why it
   * cannot start with it.
   */
  readonly other?: { readonly problem?: string; readonly value: string };
  /** In a started Session: the executors or models a new Session can carry this conversation to. */
  readonly switches?: {
    readonly items: readonly PickerItem[];
    readonly label: string;
  };
};

export type PickerChange = {
  /** A section's id, or a worktree field the person typed. */
  readonly kind: keyof WorktreeChoice | PickerSectionId;
  readonly value: string;
};

/** What the trigger and the header's meta line show. */
export type PickerSummary = {
  readonly effort?: string;
  readonly executor: string;
  /** The protocol executor id, for the executor icon. */
  readonly executorId: string;
  /** The vendor mode a new Session runs with host authority, outside the Maia sandbox: the picker marks it. */
  readonly hostMode?: string;
  /** The machine segment: absent when the data offers no machines. */
  readonly machine?: string;
  readonly model?: string;
  /** The Session names no effort and the Node names no default level, though the model takes one: the chip reads "Default effort". */
  readonly vendorEffort?: true;
};

export const NEW_SESSION_WITH = "New Session with…";

/** The switch a "New Session with…" item asks for: its section names what changes. */
export const switchOf = (id: PickerSectionId, value: string): SwitchTarget =>
  id === "model" ? { model: value } : { executor: value };
/** A started Session keeps its machine here: the Node moves a Session through the CLI, which the browser cannot call yet. */
export const MACHINE_FIXED_NOTE =
  "A Session stays on its machine. To move it, use the CLI: maia session move <session-id> --to-node <name>";
/** The machine value that leaves the choice to the Node: the best available. */
export const AUTO = "auto";
export const FIXED_NOTE = "Fixed for this Session";
export const NEW_ONLY_NOTE = "Applies to new Sessions";
/** A started Session that takes a new model or effort in place: the change reaches its next turn. */
export const NEXT_TURN_NOTE = "Applies from the next turn";

const EFFORT_NAMES: Readonly<Record<string, string>> = { xhigh: "Extra high" };
const DEFAULT_EFFORT = "medium";
const AUTO_NAME = "Auto";
const AUTO_ITEM_LABEL = "Auto (best available)";
/** The permission value that keeps the Maia sandbox: no host authority. */
export const SANDBOX = "sandbox";
const SANDBOX_LABEL = "Maia sandbox";
const HOST_NOTE = "Leaves the sandbox: runs as you on this machine";
/** The vendor permission modes in the person's words, by the protocol's names. */
const PERMISSION_NAMES = new Map<string, string>([
  ["acceptEdits", "Accept edits"],
  ["bypassPermissions", "Bypass permissions"],
  ["default", "Ask for each tool"],
  ["dontAsk", "Don't ask"],
  ["never", "Never ask"],
  ["on-request", "Ask on request"],
  ["plan", "Plan only"],
  ["untrusted", "Ask for untrusted commands"],
]);
/** A vendor mode in the person's words, or its protocol name when it has none. */
const permissionLabel = (value: string): string =>
  PERMISSION_NAMES.get(value) ?? value;

/**
 * The item a pick would leave the Maia sandbox for: a permission mode run
 * with host authority, picked while the Session still keeps the sandbox.
 * The picker asks before it applies one; any other pick applies at once.
 */
export const sandboxExitOf = (
  change: PickerChange,
  sections: readonly PickerSection[],
): PickerItem | undefined => {
  if (change.kind !== "permission") return undefined;
  const items = sections.find(({ id }) => id === "permission")?.items ?? [];
  const outside = items.some(
    ({ checked, leavesSandbox }) => checked && leavesSandbox === true,
  );
  const item = items.find(({ value }) => value === change.value);
  return outside || item?.leavesSandbox !== true ? undefined : item;
};

/** Why a worktree Session offers no vendor mode: `session.create` takes no host authority with a worktree. */
const SANDBOX_ONLY = "A worktree Session runs in the Maia sandbox";
const CHECKOUT_LABELS: Readonly<Record<PickerCheckout, string>> = {
  local: "This checkout",
  worktree: "New worktree",
};
/** Sections whose choices add up to more than this get the filter field. */
export const FILTER_FROM = 8;

/**
 * A new Session's draft is new; any conversation the Node already holds is
 * started, even before its first message, so its fixed choices stay fixed.
 */
export const phaseOf = (kind: ConversationRef["kind"]): PickerPhase =>
  kind === "new" ? "new" : "started";

/** `xhigh` reads "Extra high"; any other level reads in sentence case. */
export const effortLabel = (level: string): string =>
  EFFORT_NAMES[level] ?? `${level.slice(0, 1).toUpperCase()}${level.slice(1)}`;

const nonEmpty = (value: string | undefined) =>
  value === undefined || value === "" ? undefined : value;

const executorIn = (options: PickerOffer, id: string) =>
  options.executors.find((executor) => executor.id === id);

const machineIn = (options: PickerOffer, id: string | undefined) =>
  options.machines?.find((machine) => machine.id === id);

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

/** Why a new Session cannot start on an executor: the machine lacks it, or the Node says why. */
const unavailableReason = (
  executor: PickerExecutorOffer,
  on?: Machine,
): string | undefined => {
  if (on !== undefined && !on.executors.includes(executor.id))
    return `Not installed on ${on.name}`;
  return executor.unavailable;
};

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

const executorSection = (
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

/** The model value that names none: the vendor CLI runs its own default. */
export const DEFAULT_MODEL = "";

/** What the Node says of a model the executor lists: its name and the effort levels it takes. */
const modelFactsOf = (
  executor: PickerExecutorOffer | undefined,
  model: string | undefined,
) => (model === undefined ? undefined : executor?.modelFacts?.get(model));

/**
 * A model as the picker names it: "Default" for the CLI's own, else the
 * name the Node gives it, else its id. The Node owns the names
 * (`connection.models.list`); the picker never makes one up.
 */
export const modelNameOf = (
  executor: PickerExecutorOffer | undefined,
  value: string,
): string =>
  value === DEFAULT_MODEL
    ? "Default"
    : (modelFactsOf(executor, value)?.name ?? value);

/**
 * The effort levels a model takes: the ones the Node lists for it that its
 * executor defines, else every level its executor defines.
 */
export const effortsFor = (
  executor: PickerExecutorOffer | undefined,
  model: string | undefined,
): readonly string[] => {
  const levels = executor?.efforts ?? [];
  const listed = modelFactsOf(executor, model)?.efforts?.filter((level) =>
    levels.includes(level),
  );
  return listed ?? levels;
};

/** Whether a new Session's selected model has an effort choice. */
export const modelTakesEffort = (
  executor: string,
  options: PickerOffer,
  model: string,
): boolean =>
  effortsFor(
    executorIn(options, executor),
    model === DEFAULT_MODEL ? undefined : model,
  ).length > 0;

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
const machineSection = (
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

/** A permission item: the Maia sandbox, or a vendor mode run with host authority, which a worktree Session cannot take. */
const permissionItem = (
  value: string,
  checked: boolean,
  worktree: boolean,
): PickerItem => {
  const host = value !== SANDBOX;
  return {
    checked,
    disabled: host && worktree,
    label: host ? permissionLabel(value) : SANDBOX_LABEL,
    ...(host ? { reason: worktree ? SANDBOX_ONLY : HOST_NOTE } : {}),
    ...(host && !worktree ? { leavesSandbox: true as const } : {}),
    value,
  };
};

/** How a new Session asks before it acts: the Maia sandbox, or one of the executor's vendor modes; a started Session shows none. */
const permissionSection = (
  executor: PickerExecutorOffer | undefined,
  choice: PickerChoice,
  phase: PickerPhase,
): PickerSection | undefined => {
  const modes = executor?.permissions ?? [];
  if (phase === "started" || modes.length === 0) return undefined;
  const current = choice.permission ?? SANDBOX;
  return {
    id: "permission",
    items: [SANDBOX, ...modes].map((value) =>
      permissionItem(value, value === current, choice.checkout === "worktree"),
    ),
    label: "Permission",
  };
};

/** Where a new normal Session works; an offer without worktrees (an Agent's chat), or a started Session, shows none. */
const checkoutSection = (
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
const fanOutSection = (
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

/** The tool groups a person picks; `core` always loads, so the picker never offers it. */
export const TOOL_GROUPS: readonly SessionToolGroup[] =
  SESSION_TOOL_GROUP_IDS.filter((group) => group !== "core");

const TOOL_GROUP_SET: ReadonlySet<string> = new Set(TOOL_GROUPS);

/** A section that takes a set: each value checked while the choice holds it. */
const setSection = (
  id: "mcp" | "tools",
  input: {
    readonly chosen?: readonly string[];
    readonly disabled?: boolean;
    readonly label: string;
    readonly note: string;
    readonly values: readonly string[];
  },
): PickerSection => {
  const chosen = new Set(input.chosen);
  return {
    id,
    items: input.values.map((value) => ({
      checked: chosen.has(value),
      disabled: input.disabled ?? false,
      label: value,
      value,
    })),
    label: input.label,
    note: input.note,
  };
};

/** The MCP servers a new Claude Code or Codex Session can start with, when the Node registered some. */
const mcpSection = (
  options: PickerOffer,
  choice: PickerChoice,
  phase: PickerPhase,
): PickerSection | undefined => {
  const host =
    choice.permission !== undefined && choice.checkout !== "worktree";
  return phase === "started" ||
    !isVendorExecutorId(choice.executor) ||
    (options.mcpServers ?? []).length === 0
    ? undefined
    : setSection("mcp", {
        disabled: host,
        ...(choice.mcpServers === undefined
          ? {}
          : { chosen: choice.mcpServers }),
        label: "MCP servers",
        note: host
          ? "MCP servers need the Maia sandbox"
          : "Claude Code and Codex only",
        values: options.mcpServers ?? [],
      });
};

/** The tool groups a new Session starts with. */
const toolsSection = (
  choice: PickerChoice,
  phase: PickerPhase,
): PickerSection | undefined =>
  phase === "started"
    ? undefined
    : setSection("tools", {
        ...(choice.tools === undefined ? {} : { chosen: choice.tools }),
        label: "Tools",
        note: "None picked: the Node's own set",
        values: TOOL_GROUPS,
      });

/** Why a typed model cannot start a Session: the protocol checks its shape alone. */
export const MODEL_SHAPE =
  "A model id is 1 to 256 letters, digits and . _ : / @ -, and starts with a letter or digit.";

const modelProblem = (model: string | undefined) =>
  model === undefined || connectionModelIdSchema.safeParse(model).success
    ? undefined
    : MODEL_SHAPE;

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
const modelSection = (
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
export const MODEL_DEFAULT_EFFORT = "model-default";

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
const effortSection = (
  executor: PickerExecutorOffer | undefined,
  choice: PickerChoice,
  input: { readonly changeable: boolean; readonly phase: PickerPhase },
): PickerSection | undefined => {
  const fallback = modelFactsOf(executor, choice.model)?.defaultEffort;
  const canClear =
    input.phase === "started" &&
    input.changeable &&
    (fallback !== undefined ||
      choice.executor === EXECUTOR_IDS.claudeCode ||
      (choice.executor === EXECUTOR_IDS.codex && choice.effort !== undefined));
  const section = valueSection("effort", {
    ...input,
    current: choice.effort ?? (canClear ? MODEL_DEFAULT_EFFORT : fallback),
    label: (value) =>
      value === MODEL_DEFAULT_EFFORT ? "Use model default" : effortLabel(value),
    values: [
      ...(canClear ? [MODEL_DEFAULT_EFFORT] : []),
      ...effortsFor(executor, choice.model),
    ],
  });
  return markDefaultEffort(section, fallback);
};

/**
 * The sections the picker menu and drawer show, top to bottom: Machine (when
 * the data offers machines), Executor, Model, Effort, Permission, Checkout.
 * - An executor no new Session can start on (the machine lacks it, signed
 *   out, usage limit) stays listed, disabled with the reason.
 * - A new Session switches everything freely.
 * - A started Session keeps one executor and one model: each section lists
 *   it as fixed and offers "New Session with…" for the others, which the
 *   Node runs as a switch. Effort stays fixed with the reason "Applies
 *   to new Sessions", as a switch cannot change it. Where `changeable` says
 *   so (a Claude Code or Codex Session, `session.settings.set`), model and
 *   effort change in place with the note "Applies from the next turn", and
 *   Default is no model to pick. Permission and Checkout do not appear.
 * - A Model, Effort or Permission section with no values does not appear.
 */
export const pickerSections = (input: {
  readonly changeable?: Changeable;
  readonly choice: PickerChoice;
  readonly options: PickerOffer;
  readonly phase: PickerPhase;
}): readonly PickerSection[] => {
  const { changeable, choice, options, phase } = input;
  const executor = executorIn(options, choice.executor);
  return [
    machineSection(options, choice, phase),
    executorSection(options, choice, phase),
    modelSection(executor, {
      changeable: changeable?.model === true,
      ...(choice.model === undefined ? {} : { model: choice.model }),
      phase,
    }),
    effortSection(executor, choice, {
      changeable: changeable?.effort === true,
      phase,
    }),
    permissionSection(executor, choice, phase),
    checkoutSection(options, choice, phase),
    fanOutSection(options, choice, phase),
    toolsSection(choice, phase),
    mcpSection(options, choice, phase),
  ].filter((section) => section !== undefined);
};

/** The count of choices the sections list, which decides whether the filter field shows. */
export const itemCount = (sections: readonly PickerSection[]): number =>
  sections.reduce((sum, { items }) => sum + items.length, 0);

/**
 * The sections whose items match a typed filter, case-insensitive on the
 * label and the protocol value; a section with no match leaves, and an empty
 * filter keeps everything.
 */
export const filterSections = (
  sections: readonly PickerSection[],
  query: string,
): readonly PickerSection[] => {
  const needle = query.trim().toLowerCase();
  if (needle === "") return sections;
  const matches = ({ label, value }: PickerItem) =>
    label.toLowerCase().includes(needle) ||
    value.toLowerCase().includes(needle);
  return sections
    .map((section) => ({ ...section, items: section.items.filter(matches) }))
    .filter(({ items }) => items.length > 0);
};

/** The first choice the filtered sections still offer, for Enter in the filter field. */
export const firstPick = (
  sections: readonly PickerSection[],
): PickerChange | undefined => {
  const section = sections.find(({ items }) =>
    items.some(({ disabled }) => !disabled),
  );
  const item = section?.items.find(({ disabled }) => !disabled);
  return section === undefined || item === undefined
    ? undefined
    : { kind: section.id, value: item.value };
};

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

/**
 * A model, or Default, which names none. An effort the new model does not
 * take leaves, so the model runs its own default level.
 */
const withModel = (
  choice: PickerChoice,
  options: PickerOffer,
  value: string,
): PickerChoice => {
  const { effort, model: _model, ...kept } = choice;
  const model = value === DEFAULT_MODEL ? undefined : value;
  const levels = effortsFor(executorIn(options, choice.executor), model);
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
  switch (change.kind) {
    case "baseRef":
    case "branch":
      return withTyped(choice, change.kind, change.value);
    case "checkout":
      return withCheckout(choice, change.value);
    case "effort":
      return withEffort(choice, change.value);
    case "executor":
      return withoutFanOut(
        withExecutor(choice, options, change.value),
        (id) => id === change.value,
      );
    case "fanOut":
    case "mcp":
    case "tools":
      return withSet(choice, change.kind, change.value);
    case "machine":
      return withMachine(choice, options, change.value);
    case "model":
      return withModel(choice, options, change.value);
    case "permission":
      return withPermission(choice, change.value);
  }
};

type Effort = NonNullable<SessionCreateParameters["effort"]>;
type Permission = NonNullable<SessionCreateParameters["permission"]>;

/** The `session.create` fields a choice sets; the caller adds the command, Workspace and revision. */
export type { SessionCreateFields } from "../../frame";

const EFFORTS: ReadonlySet<string> = new Set(
  Object.values(SESSION_EFFORT_LEVELS).flat(),
);
const PERMISSIONS: ReadonlySet<string> = new Set(
  Object.values(SESSION_PERMISSION_MODES).flat(),
);

const isEffort = (value: string): value is Effort => EFFORTS.has(value);
const isPermission = (value: string): value is Permission =>
  PERMISSIONS.has(value);

/** A value the executor still defines and the protocol names, else none. */
const definedBy = <TValue extends string>(
  value: string | undefined,
  allowed: readonly string[] | undefined,
  named: (value: string) => value is TValue,
): TValue | undefined =>
  value !== undefined && (allowed ?? []).includes(value) && named(value)
    ? value
    : undefined;

/**
 * Where the Session runs: its own worktree, or this checkout with a vendor
 * permission mode under host authority. The protocol takes no host
 * authority with a worktree, so a worktree sends no permission.
 */
const placementOf = (
  choice: PickerChoice,
  permission: Permission | undefined,
): Pick<SessionCreateFields, "hostAuthority" | "permission" | "worktree"> => {
  if (choice.checkout === "worktree")
    return { worktree: worktreeRequestOf(choice) };
  return permission === undefined
    ? {}
    : { hostAuthority: true as const, permission };
};

const isToolGroup = (value: string): value is SessionToolGroup =>
  TOOL_GROUP_SET.has(value);

/**
 * The tool set a new Session starts with: the groups the protocol names, and
 * the servers the Node still registers, for Claude Code or Codex alone.
 */
const toolSetOf = (
  choice: PickerChoice,
  options: PickerOffer,
  hostAuthority: boolean,
): Pick<SessionCreateFields, "mcpServers" | "tools"> => {
  const tools = (choice.tools ?? []).filter(isToolGroup);
  const servers =
    !hostAuthority && isVendorExecutorId(choice.executor)
      ? (choice.mcpServers ?? []).filter((name) =>
          (options.mcpServers ?? []).includes(name),
        )
      : [];
  return {
    ...(servers.length === 0 ? {} : { mcpServers: servers }),
    ...(tools.length === 0 ? {} : { tools }),
  };
};

/**
 * What a new Session's `session.create` carries from the picker, within the
 * protocol's rules: a model with the executor's account alone, an effort
 * the executor defines, a permission mode with host authority alone, and a
 * worktree without host authority. Machine placement has no field yet (G12),
 * so the machine never reaches it.
 */
export const sessionCreateFieldsOf = (
  choice: PickerChoice,
  options: PickerOffer,
): SessionCreateFields => {
  const executor = executorIn(options, choice.executor);
  const connectionId = executor?.connectionId;
  const effort = definedBy(
    choice.effort,
    effortsFor(executor, choice.model),
    isEffort,
  );
  const placement = placementOf(
    choice,
    definedBy(choice.permission, executor?.permissions, isPermission),
  );
  return {
    ...(connectionId === undefined ? {} : { connectionId }),
    ...(effort === undefined ? {} : { effort }),
    ...(choice.executor === "" || executor?.connectionOnly === true
      ? {}
      : { executor: choice.executor }),
    ...(choice.model === undefined || connectionId === undefined
      ? {}
      : { model: choice.model }),
    ...placement,
    ...toolSetOf(choice, options, placement.hostAuthority === true),
  };
};
