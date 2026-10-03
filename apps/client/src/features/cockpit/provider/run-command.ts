import type { CommandAvailability } from "@maiaos/client-core/cockpit";
import {
  commandDefinition,
  type CommandId,
} from "@maiaos/client-core/commands";
import type { AppRoute } from "@maiaos/client-core/navigation";
import type { RefObject } from "react";

import type { InputFieldHandle } from "../../../ui/atoms";
import type { DockDictation } from "../dictation";
import type { SessionDetailControls } from "../session";

import type { KeyPress } from "./keyboard-port";
import type { CockpitUiAction } from "./ui.model";

/**
 * What the open page offers the keyboard: its rows in display order, its
 * search field and paging, and the Session it shows, if any.
 */
export type PageKeys = {
  readonly filterRef?: RefObject<InputFieldHandle | null>;
  readonly ids: readonly string[];
  readonly nextPage?: () => void;
  /** Opens a row by ID; Session rows open their route when absent. */
  readonly open?: (id: string) => void;
  readonly previousPage?: () => void;
  /** The Project new Sessions default to on this page. */
  readonly projectId?: string;
  /** The page's own route, for the back key and the parent. */
  readonly route: AppRoute;
  /** The Session the page shows. */
  readonly sessionId?: string;
  /** Set when `ids` are Session IDs, which Session commands act on. */
  readonly sessionRows?: true;
};

export type CommandTargets = {
  readonly controls: RefObject<SessionDetailControls | undefined>;
  /** The mounted command dock's dictation, for its keys. */
  readonly dictation: RefObject<DockDictation | undefined>;
  readonly dispatch: (action: CockpitUiAction) => void;
  readonly keys: PageKeys;
  readonly navigate: {
    readonly back: () => void;
    readonly forward: () => void;
    readonly go: (route: AppRoute) => void;
  };
  readonly selectedId?: string;
};

const VIEWS = new Map<CommandId, AppRoute>([
  ["view.attention", { name: "attention" }],
  ["view.home", { name: "home" }],
  ["view.nodes", { name: "nodes" }],
  ["view.onboarding", { name: "start" }],
  ["view.portfolio", { name: "sessions" }],
]);

/** The selected row, when the open page shows it. */
const shownSelection = ({
  keys,
  selectedId,
}: Pick<CommandTargets, "keys" | "selectedId">): string | undefined =>
  selectedId !== undefined && keys.ids.includes(selectedId)
    ? selectedId
    : undefined;

/**
 * Whether a command can do anything now. The launcher hides the rest and
 * a key for them keeps its browser default.
 */
export const commandAvailable = (
  targets: Pick<CommandTargets, "keys" | "selectedId">,
  command: CommandId,
): boolean => {
  const { keys } = targets;
  const onSession = keys.sessionId !== undefined;
  const selected = shownSelection(targets) !== undefined;
  const sessionRow = selected && keys.sessionRows === true;
  const rules: Partial<Record<CommandId, boolean>> = {
    ["attention.next"]: !onSession && keys.ids.length > 0,
    ["attention.open"]:
      !onSession && (sessionRow || (selected && keys.open !== undefined)),
    ["attention.previous"]: !onSession && keys.ids.length > 0,
    // Dictation runs from its keys and the microphone, never the launcher.
    ["composer.cancelDictation"]: false,
    ["composer.dictate"]: false,
    ["composer.send"]: onSession,
    ["detail.close"]: keys.route.name !== "home",
    ["launcher.open"]: false,
    ["nav.back"]: false,
    ["nav.forward"]: false,
    ["overlay.close"]: false,
    ["page.next"]: keys.nextPage !== undefined,
    ["page.previous"]: keys.previousPage !== undefined,
    ["session.archive"]: onSession || sessionRow,
    ["session.stop"]: onSession || sessionRow,
    ["turn.interrupt"]: onSession,
    ["turn.wait"]: onSession,
  };
  return rules[command] ?? commandDefinition(command).unavailable === undefined;
};

/** The launcher's view of `commandAvailable`. */
export const launcherAvailability =
  (targets: Pick<CommandTargets, "keys" | "selectedId">): CommandAvailability =>
  (command) =>
    commandAvailable(targets, command);

/** Composer commands act on the open Session; send needs the composer focused. */
const composerCommand = (
  targets: CommandTargets,
  command: CommandId,
  press?: KeyPress,
): boolean => {
  const controls = targets.controls.current;
  if (controls === undefined) return false;
  if (command === "composer.send") {
    if (press !== undefined && press.surface !== "composer") return false;
    // While dictating, the field shows text the draft does not hold yet.
    if (targets.dictation.current?.dictating() !== true) controls.send();
  }
  if (command === "turn.wait") controls.wait();
  if (command === "turn.interrupt") controls.prepareInterrupt();
  return true;
};

const COMPOSER = new Set<CommandId>([
  "composer.send",
  "turn.interrupt",
  "turn.wait",
]);

/**
 * Dictation keys act on the mounted dock from inside its field; Escape
 * cancels a running session and otherwise keeps its meaning.
 */
const dictationCommand = (
  targets: CommandTargets,
  command: CommandId,
  press?: KeyPress,
): boolean => {
  const dock = targets.dictation.current;
  if (dock === undefined || press?.surface !== "composer") return false;
  if (command === "composer.cancelDictation") return dock.cancel();
  dock.toggle();
  return true;
};

const DICTATION = new Set<CommandId>([
  "composer.cancelDictation",
  "composer.dictate",
]);

type Move = (targets: CommandTargets) => void;

const openSelected: Move = (targets) => {
  const { keys, navigate } = targets;
  const selectedId = shownSelection(targets);
  if (selectedId === undefined) return;
  if (keys.open !== undefined) keys.open(selectedId);
  else if (keys.sessionRows === true)
    navigate.go({ name: "session", sessionId: selectedId });
};

const focusSearch: Move = ({ keys, navigate }) => {
  if (keys.filterRef === undefined) navigate.go({ name: "sessions" });
  else keys.filterRef.current?.focus();
};

/** Commands that move between pages; the URL records where they lead. */
const MOVES = new Map<CommandId, Move>([
  ["attention.open", openSelected],
  [
    "detail.close",
    ({ navigate }) => {
      navigate.back();
    },
  ],
  ["list.filter", focusSearch],
  [
    "nav.back",
    ({ navigate }) => {
      navigate.back();
    },
  ],
  [
    "nav.forward",
    ({ navigate }) => {
      navigate.forward();
    },
  ],
  ["page.next", ({ keys }) => keys.nextPage?.()],
  ["page.previous", ({ keys }) => keys.previousPage?.()],
  ...[...VIEWS].map(([command, route]): [CommandId, Move] => [
    command,
    ({ navigate }) => {
      navigate.go(route);
    },
  ]),
]);

const ALWAYS = new Set<CommandId>([
  "launcher.open",
  "nav.back",
  "nav.forward",
  "overlay.close",
]);

/**
 * Runs one command and says whether it used the key; a command that can do
 * nothing now leaves the key alone.
 */
export const runCommand = (
  targets: CommandTargets,
  command: CommandId,
  press?: KeyPress,
): boolean => {
  const { dispatch, keys } = targets;
  if (DICTATION.has(command)) return dictationCommand(targets, command, press);
  if (!ALWAYS.has(command) && !commandAvailable(targets, command)) {
    const { unavailable } = commandDefinition(command);
    if (unavailable !== undefined)
      dispatch({ notice: unavailable, type: "notice" });
    return unavailable !== undefined;
  }
  if (COMPOSER.has(command)) return composerCommand(targets, command, press);
  const move = MOVES.get(command);
  if (move !== undefined) {
    move(targets);
    return true;
  }
  dispatch({
    command,
    ids: keys.ids,
    type: "command",
    ...(keys.sessionId === undefined ? {} : { sessionId: keys.sessionId }),
  });
  return true;
};
