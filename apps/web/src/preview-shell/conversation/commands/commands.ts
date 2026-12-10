import { parseSessionCommandLine } from "@maiaos/protocol";

import type { HarnessCommands, HarnessEntry } from "../../chat-tools";

/** The right-panel tabs a command opens. Home lists the Sessions, Agents and Routines. */
export type PanelTab = "automation" | "home" | "settings";

export type CommandName =
  "agent" | "goal" | "new" | "routine" | "sessions" | "settings" | "task";

export type CommandSpec = {
  /** Runs through `onCommand` when the line carries text, or when it needs none. */
  readonly acts: boolean;
  /** The text after the name: none, optional or required. */
  readonly args: "none" | "optional" | "required";
  /** The word that stands for that text in the menu: `/task <title>`. */
  readonly argsHint: string;
  readonly name: CommandName;
  /** The tab it opens: always when it does not act, else when no text follows the name. */
  readonly opens?: PanelTab;
  /** It acts on the shown Session's goal, so it needs that goal in reach (`Reach.goal`). */
  readonly sessionGoal?: true;
  readonly summary: string;
};

/** What the conversation can do for a command: act on it, edit the shown Session's goal, open a tab. */
export type Reach = {
  readonly command: boolean;
  readonly goal: boolean;
  readonly panel: boolean;
};

/**
 * What a line of the composer means once the person sends it. A declared
 * executor command never goes as plain text, since the Node refuses that
 * send: a runnable one goes to its preview (`harness`), a refused one
 * (`refused`) or one that runs alone with text after it (`alone`) holds
 * Send.
 */
export type Outcome =
  | {
      readonly args: string;
      readonly kind: "command";
      readonly name: CommandName;
    }
  | {
      readonly args?: string;
      readonly entry: HarnessEntry;
      readonly kind: "harness";
    }
  | { readonly entry: HarnessEntry; readonly kind: "alone" }
  | { readonly entry: HarnessEntry; readonly kind: "refused" }
  | { readonly kind: "needs-args"; readonly spec: CommandSpec }
  | { readonly kind: "panel"; readonly tab: PanelTab }
  | { readonly kind: "text" };

/** One row of the menu: Maia's own command, or one the Session's executor declares. */
export type MenuItem =
  | { readonly entry: HarnessEntry; readonly kind: "harness" }
  | { readonly kind: "app"; readonly spec: CommandSpec };

/** What choosing a menu row does: type the rest of the line, or run the command. */
export type MenuPick =
  | { readonly draft: string; readonly kind: "complete" }
  | { readonly kind: "run"; readonly text: string };

/** The part of a key event the menu reads. */
export type MenuPress = {
  readonly isComposing: boolean;
  readonly key: string;
  readonly shiftKey: boolean;
};

export type MenuIntent = "dismiss" | "next" | "pick" | "previous";

/** Every command, in menu order. */
export const COMMANDS: readonly CommandSpec[] = [
  {
    acts: true,
    args: "optional",
    argsHint: "prompt",
    name: "new",
    summary: "Start a new Session",
  },
  {
    acts: true,
    args: "required",
    argsHint: "title",
    name: "task",
    summary: "Add a task",
  },
  {
    acts: true,
    args: "optional",
    argsHint: "goal",
    name: "goal",
    sessionGoal: true,
    summary: "Set this Session's goal",
  },
  {
    acts: true,
    args: "optional",
    argsHint: "name",
    name: "agent",
    opens: "automation",
    summary: "Open or create an Agent",
  },
  {
    acts: true,
    args: "optional",
    argsHint: "name",
    name: "routine",
    opens: "automation",
    summary: "Open or create a Routine",
  },
  {
    acts: false,
    args: "none",
    argsHint: "",
    name: "sessions",
    opens: "home",
    summary: "Show the Sessions",
  },
  {
    acts: false,
    args: "none",
    argsHint: "",
    name: "settings",
    opens: "settings",
    summary: "Open the settings",
  },
];

const NO_ITEMS: readonly MenuItem[] = [];
const TEXT: Outcome = { kind: "text" };
const NAMING = /^\/((?:[a-z][a-z0-9-]*)?)$/iu;
const LINE = /^\/([a-z][a-z0-9-]*)(?:\s+([\s\S]*))?$/iu;

const isAvailable = (spec: CommandSpec, reach: Reach): boolean =>
  (spec.acts &&
    reach.command &&
    (spec.sessionGoal === undefined || reach.goal)) ||
  (spec.opens !== undefined && reach.panel);

/** The command a line names, with the text after the name; none for plain text or an unknown name. */
export const parseCommand = (
  line: string,
): undefined | { readonly args: string; readonly spec: CommandSpec } => {
  const match = LINE.exec(line);
  const name = match?.[1]?.toLowerCase();
  const spec = COMMANDS.find((candidate) => candidate.name === name);
  return spec === undefined
    ? undefined
    : { args: (match?.[2] ?? "").trim(), spec };
};

/**
 * The rows the menu lists while the line is `/` and the start of a name:
 * Maia's own commands, then the executor's. An executor command named like
 * one of Maia's in reach stays out, as Send would run Maia's, so `/goal` is
 * Maia's alone where a Session's goal is in reach, and the executor's elsewhere.
 */
export const menuOf = (
  line: string,
  reach: Reach,
  harness?: HarnessCommands,
): readonly MenuItem[] => {
  const typed = NAMING.exec(line)?.[1]?.toLowerCase();
  if (typed === undefined) return NO_ITEMS;
  const specs = COMMANDS.filter(
    (spec) => spec.name.startsWith(typed) && isAvailable(spec, reach),
  );
  const mine: ReadonlySet<string> = new Set(specs.map(({ name }) => name));
  const executor = (harness?.entries ?? [])
    .filter(({ name }) => name.startsWith(typed) && !mine.has(name))
    .map((entry): MenuItem => ({ entry, kind: "harness" }));
  return [
    ...specs.map((spec): MenuItem => ({ kind: "app", spec })),
    ...executor,
  ];
};

/** What a line naming an executor command does: preview it, or hold Send. */
const harnessOutcomeOf = (line: string, harness?: HarnessCommands): Outcome => {
  const parsed = parseSessionCommandLine(line);
  const entry =
    parsed === undefined
      ? undefined
      : harness?.entries.find(({ name }) => name === parsed.name);
  if (parsed === undefined || entry === undefined) return TEXT;
  if (entry.class === "refused") return { entry, kind: "refused" };
  const { arguments: arguments_ } = parsed;
  if (arguments_ === undefined) return { entry, kind: "harness" };
  return entry.takesArguments
    ? { args: arguments_, entry, kind: "harness" }
    : { entry, kind: "alone" };
};

/**
 * What sending the line does. Maia's own command first; then a command the
 * Session's executor declares, which never goes as text (the Node refuses
 * it). Plain text, an unknown name and a command the conversation cannot
 * reach go as text.
 */
export const resolveCommand = (
  line: string,
  reach: Reach,
  harness?: HarnessCommands,
): Outcome => {
  const parsed = parseCommand(line);
  if (parsed === undefined || !isAvailable(parsed.spec, reach))
    return harnessOutcomeOf(line, harness);
  const { args, spec } = parsed;
  const opensTab =
    spec.opens !== undefined &&
    reach.panel &&
    (args === "" || !spec.acts || !reach.command);
  if (opensTab && spec.opens !== undefined)
    return { kind: "panel", tab: spec.opens };
  if (spec.args === "required" && args === "")
    return { kind: "needs-args", spec };
  return { args, kind: "command", name: spec.name };
};

/**
 * A command with no text to add runs at once; the others wait for the rest
 * of the line. A refused executor command takes no pick.
 */
export const pickOf = (item: MenuItem): MenuPick | undefined => {
  if (item.kind === "harness") {
    const { entry } = item;
    if (entry.class === "refused") return undefined;
    return entry.takesArguments
      ? { draft: `/${entry.name} `, kind: "complete" }
      : { kind: "run", text: `/${entry.name}` };
  }
  const { spec } = item;
  return spec.args === "none"
    ? { kind: "run", text: `/${spec.name}` }
    : { draft: `/${spec.name} `, kind: "complete" };
};

/** The line as the menu writes it: `/task <title>`, `/new [prompt]`, `/settings`, `/compact [text]`. */
export const usageOf = (item: MenuItem): string => {
  if (item.kind === "harness") {
    const { entry } = item;
    return entry.takesArguments && entry.class !== "refused"
      ? `/${entry.name} [text]`
      : `/${entry.name}`;
  }
  const { spec } = item;
  if (spec.args === "none") return `/${spec.name}`;
  const hint =
    spec.args === "required" ? `<${spec.argsHint}>` : `[${spec.argsHint}]`;
  return `/${spec.name} ${hint}`;
};

/** The row's own key: an executor command never shares Maia's. */
export const itemKeyOf = (item: MenuItem): string =>
  item.kind === "app" ? item.spec.name : `harness-${item.entry.name}`;

/** What a row says after its usage. */
export const summaryOf = (item: MenuItem): string =>
  item.kind === "app" ? item.spec.summary : item.entry.summary;

/** What to tell a person who sent a command that needs text and has none. */
export const hintOf = (spec: CommandSpec): string =>
  `Add the ${spec.argsHint} after /${spec.name}`;

/** Why Send holds on the line, in plain words; none while it may go. */
export const heldHintOf = (outcome: Outcome): string | undefined => {
  if (outcome.kind === "needs-args") return hintOf(outcome.spec);
  if (outcome.kind === "refused") return outcome.entry.summary;
  if (outcome.kind === "alone")
    return `Send /${outcome.entry.name} alone, with no text after it.`;
  return undefined;
};

/** What a key does while the menu is open; `undefined` leaves the key to the field. */
export const menuIntentOf = (press: MenuPress): MenuIntent | undefined => {
  if (press.isComposing) return undefined;
  if (press.key === "ArrowDown") return "next";
  if (press.key === "ArrowUp") return "previous";
  if (press.key === "Escape") return "dismiss";
  if ((press.key === "Enter" || press.key === "Tab") && !press.shiftKey)
    return "pick";
  return undefined;
};

/** What a key does to the open menu: close it, run a row or move the highlight. */
export type MenuStep =
  | { readonly item: MenuItem; readonly kind: "pick" }
  | { readonly kind: "dismiss" }
  | { readonly kind: "move"; readonly row: number };

/** The highlighted row, kept inside a list that may have shrunk. */
export const rowOf = (active: number, count: number): number =>
  Math.min(active, Math.max(count - 1, 0));

/** The step a key takes over `items` with `row` highlighted; none leaves the key to the field. */
export const menuStepOf = (
  press: MenuPress,
  items: readonly MenuItem[],
  row: number,
): MenuStep | undefined => {
  const intent = items.length === 0 ? undefined : menuIntentOf(press);
  const chosen = items[row];
  if (intent === "dismiss") return { kind: "dismiss" };
  if (intent === "pick")
    return chosen === undefined ? undefined : { item: chosen, kind: "pick" };
  if (intent === "next" || intent === "previous")
    return { kind: "move", row: stepOf(row, intent, items.length) };
  return undefined;
};

/** The row after a step, wrapping at both ends. */
export const stepOf = (
  current: number,
  intent: "next" | "previous",
  count: number,
): number => {
  if (count === 0) return 0;
  return (current + (intent === "next" ? 1 : count - 1)) % count;
};
