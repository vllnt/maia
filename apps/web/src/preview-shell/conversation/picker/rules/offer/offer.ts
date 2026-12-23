import type { StatusTone, StatusWords } from "@maiaos/client-core/status-tone";
import {
  connectionModelIdSchema,
  SESSION_TOOL_GROUP_IDS,
  type SessionToolGroup,
} from "@maiaos/protocol";

import type {
  Machine,
  Picker,
  PickerExecutor,
  PickerOptions,
} from "../../../..";
import type { ConversationRef } from "../../../../frame";
import type { PickerCheckout, WorktreeChoice } from "../../worktree";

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
  /** The account serving each model in a combined catalog. */
  readonly modelAccounts?: ReadonlyMap<string, string>;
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
  /** A model picked from another harness in global search or Favorites. */
  readonly executor?: string;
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

/** The permission value that keeps the Maia sandbox: no host authority. */
export const SANDBOX = "sandbox";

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
export const permissionLabel = (value: string): string =>
  PERMISSION_NAMES.get(value) ?? value;

/**
 * A new Session's draft is new; any conversation the Node already holds is
 * started, even before its first message, so its fixed choices stay fixed.
 */
export const phaseOf = (kind: ConversationRef["kind"]): PickerPhase =>
  kind === "new" ? "new" : "started";

/** `xhigh` reads "Extra high"; any other level reads in sentence case. */
export const effortLabel = (level: string): string =>
  EFFORT_NAMES[level] ?? `${level.slice(0, 1).toUpperCase()}${level.slice(1)}`;

export const executorIn = (options: PickerOffer, id: string) =>
  options.executors.find((executor) => executor.id === id);

export const machineIn = (options: PickerOffer, id: string | undefined) =>
  options.machines?.find((machine) => machine.id === id);

/** Why a new Session cannot start on an executor: the machine lacks it, or the Node says why. */
export const unavailableReason = (
  executor: PickerExecutorOffer,
  on?: Machine,
): string | undefined => {
  if (on !== undefined && !on.executors.includes(executor.id))
    return `Not installed on ${on.name}`;
  return executor.unavailable;
};

/** The model value that names none: the vendor CLI runs its own default. */
export const DEFAULT_MODEL = "";

/** The offered account serving a model, or the harness's account when it has one catalog. */
export const modelAccountOf = (
  executor: PickerExecutorOffer | undefined,
  model: string | undefined,
) =>
  (model === undefined ? undefined : executor?.modelAccounts?.get(model)) ??
  executor?.connectionId;

/** What the Node says of a model the executor lists: its name and the effort levels it takes. */
export const modelFactsOf = (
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

/** The tool groups a person picks; `core` always loads, so the picker never offers it. */
export const TOOL_GROUPS: readonly SessionToolGroup[] =
  SESSION_TOOL_GROUP_IDS.filter((group) => group !== "core");

/** Why a typed model cannot start a Session: the protocol checks its shape alone. */
export const MODEL_SHAPE =
  "A model id is 1 to 256 letters, digits and . _ : / @ -, and starts with a letter or digit.";

export const modelProblem = (model: string | undefined) =>
  model === undefined || connectionModelIdSchema.safeParse(model).success
    ? undefined
    : MODEL_SHAPE;

export const MODEL_DEFAULT_EFFORT = "model-default";
