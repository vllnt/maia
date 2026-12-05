"use client";

import { createContext, type ReactNode, use, useEffect } from "react";

import type { ForkPoint, SwitchTarget } from "..";

/** What the Node's fork or switch preview binds, in the words the confirmation shows. */
export type ForkView = {
  /** The commit the fork's worktree starts from, when the Session has one. */
  readonly checkpoint?: string;
  /** How a fork reruns its turn: its prompt again (`retry`) or the person's new text (`edit`); absent on a plain fork. */
  readonly rerun?: "edit" | "retry";
  readonly sessionId: string;
  /** Where a switch moves the conversation; absent on a fork. */
  readonly target?: SwitchTarget;
  /** The turn a fork stops at, or stops before when it reruns it. */
  readonly turnId?: string;
  /** When the preview's proof expires (ISO); a later confirmation asks again. */
  readonly validUntil: string;
};

/**
 * Where a fork or a switch (a fork onto another executor or model, `target`)
 * stands: asking the Node what it would do, ready for the
 * person's explicit confirmation, confirming, forked (with the receipt),
 * an offer that expired before the confirmation (nothing sent; ask again),
 * or refused with the Node's words.
 */
export type ForkState =
  | { readonly preview: ForkView; readonly status: "confirming" }
  | { readonly preview: ForkView; readonly status: "expired" }
  | { readonly preview: ForkView; readonly status: "ready" }
  | {
      readonly receiptId: string;
      /** The new Session. */
      readonly sessionId: string;
      readonly status: "forked";
      readonly target?: SwitchTarget;
    }
  | {
      readonly sessionId: string;
      readonly status: "previewing";
      readonly target?: SwitchTarget;
    }
  | {
      readonly status: "failed";
      readonly target?: SwitchTarget;
      readonly text: string;
    }
  | { readonly status: "idle" };

/** Why this Node would refuse a new Session of an executor now (`session.placement.show`). */
export type PlacementRefusal = {
  /** The Node's own sentence, shown under `text` as it came. */
  readonly reason?: string;
  /** The plain words, from the placement's figures. */
  readonly text: string;
};

/** One command of a Session's executor, as the composer's menu lists it. */
export type HarnessEntry = {
  /** How Maia runs it: at once when it reads, after the person's Run when it changes the Session, or never. */
  readonly class: "mutating" | "read-only" | "refused";
  readonly name: string;
  /** What the row says: how a runnable one runs, or what to do instead of a refused one. */
  readonly summary: string;
  /** False for a command that runs alone: the composer holds text after its name. */
  readonly takesArguments: boolean;
};

/** The commands a Session's executor declares (`session.command.list`), under the executor's name. */
export type HarnessCommands = {
  readonly entries: readonly HarnessEntry[];
  /** The group label over them in the menu: "Claude Code" or "Codex". */
  readonly executor: string;
};

/** One command to run on a Session: its name, the text after it, and what to do once the Node took it. */
export type CommandRequest = {
  readonly name: string;
  /** Runs once the Node took the command: the composer settles its draft. */
  readonly onDone?: () => void;
  /** The text after the name: `focus on tests` in `/review focus on tests`. */
  readonly text?: string;
};

/** Whether a run is on its way to the Node, so a second ask waits. */
export const isRunBusy = (run: CommandRun): boolean =>
  run.status === "previewing" || run.status === "confirming";

/** The chat's executor commands: each watched Session's last good list, the one run over the composer, and the presses that move it. */
export type CommandTools = {
  /** Asks the Node again for the same command, after its offer no longer held. */
  readonly askAgain: () => void;
  readonly cancel: () => void;
  /** Runs the ready mutating command under its preview's command ID. */
  readonly confirm: () => void;
  /** Each watched Session's list; one with no command to run lists none. */
  readonly lists: ReadonlyMap<string, HarnessCommands>;
  /** The last read of the lists failed: the page could not check a Session with none yet, and reads again soon. */
  readonly listsFailed: boolean;
  /** Confirms the same offer again, under the same command ID, after the Node did not answer. */
  readonly retry: () => void;
  /** For whichever Session started it. */
  readonly run: CommandRun;
  /** Previews a command on a Session; one that reads runs at once, a mutating one waits for Run. */
  readonly start: (sessionId: string, request: CommandRequest) => void;
  /** Reads a Session's list while it shows, until the returned function runs. */
  readonly watch: (sessionId: string) => () => void;
};

/**
 * Where running one command stands, over the composer: asking the Node
 * (`previewing`), waiting for the person's Run (`ready`, a mutating
 * command, with what it does), sending (`confirming`), sent (`done`), an
 * offer that ran out before the Run (`expired`; nothing sent), no answer
 * (`unanswered`; it may have run) or refused in plain words (`failed`).
 * `line` is the command as typed: `/compact`.
 */
export type CommandRun =
  | {
      readonly does: string;
      readonly line: string;
      readonly sessionId: string;
      readonly status: "ready";
    }
  | {
      readonly line: string;
      readonly sessionId: string;
      readonly status:
        "confirming" | "done" | "expired" | "previewing" | "unanswered";
    }
  | {
      readonly line: string;
      readonly sessionId: string;
      readonly status: "failed";
      readonly text: string;
    }
  | { readonly status: "idle" };

/**
 * The chat's Node tools: each shown Session's changed files (for file
 * links), its executor's commands, and forking a Session at a turn,
 * retrying or editing a turn in a fork, or switching it to another executor
 * or model, behind preview, explicit confirmation and receipt.
 */
export type ChatTools = {
  /** Asks the Node again for the same fork or switch, after its offer expired. */
  readonly askAgain: () => void;
  readonly cancelFork: () => void;
  /** Reads the watched executors' placement again now: a refusal's Try again. */
  readonly checkPlacementAgain: () => void;
  readonly commands: CommandTools;
  readonly confirmFork: () => void;
  /** The changed file paths of each watched Session (`session.diff`), by Session id. */
  readonly files: ReadonlyMap<string, readonly string[]>;
  readonly fork: ForkState;
  /** What a new Session of each watched executor would meet: a refusal, or nothing while the Node has room or has not answered. */
  readonly refusals: ReadonlyMap<string, PlacementRefusal>;
  /** Forks the Session at `point`, or at its newest completed turn when absent. */
  readonly startFork: (sessionId: string, point?: ForkPoint) => void;
  readonly startSwitch: (sessionId: string, target: SwitchTarget) => void;
  /** Reads a Session's changed files while it shows, until the returned function runs. */
  readonly watchFiles: (sessionId: string) => () => void;
  /** Reads whether the Node has room for a new Session of each executor while a draft shows, until the returned function runs. */
  readonly watchPlacement: (executors: readonly string[]) => () => void;
};

const ToolsContext = createContext<ChatTools | undefined>(undefined);

/** Hands the chat its Node tools; absent, file links and Fork stay off. */
export const ChatToolsProvider = ({
  children,
  tools,
}: {
  readonly children: ReactNode;
  readonly tools?: ChatTools;
}) => <ToolsContext value={tools}>{children}</ToolsContext>;

/** The chat's Node tools; absent outside a Node's page. */
export const useChatTools = (): ChatTools | undefined => use(ToolsContext);

/**
 * The changed files of the Session a chat shows, read while it shows; none
 * without a Session, without tools, or before the first read.
 */
export const useSessionFiles = (
  sessionId: string | undefined,
): readonly string[] | undefined => {
  const tools = useChatTools();
  const watch = tools?.watchFiles;
  useEffect(
    () =>
      watch === undefined || sessionId === undefined
        ? undefined
        : watch(sessionId),
    [sessionId, watch],
  );
  return sessionId === undefined ? undefined : tools?.files.get(sessionId);
};

/** A Session chat's executor commands: its last good list, its run and the presses that move the run. */
export type HarnessTools = Pick<
  CommandTools,
  "askAgain" | "cancel" | "confirm" | "retry" | "run"
> & {
  /** A command on another Session is on its way: one run goes at a time, so this Session's waits. */
  readonly busyElsewhere?: boolean;
  /** Absent before the first answer. */
  readonly list?: HarnessCommands;
  /** No answer yet, and the last read failed: the page could not check this Session's commands. */
  readonly listFailed?: boolean;
  readonly start: (request: CommandRequest) => void;
};

const IDLE_RUN: CommandRun = { status: "idle" };

/** One Session's share of the chat's executor commands: its list, its run (idle while another Session's shows) and whether that other one is on its way. */
export const harnessToolsOf = (
  commands: CommandTools,
  sessionId: string,
): HarnessTools => {
  const { lists, listsFailed, run } = commands;
  const list = lists.get(sessionId);
  const here = run.status !== "idle" && run.sessionId === sessionId;
  return {
    ...commands,
    busyElsewhere: !here && isRunBusy(run),
    ...(list === undefined ? { listFailed: listsFailed } : { list }),
    run: here ? run : IDLE_RUN,
    start: (request) => {
      commands.start(sessionId, request);
    },
  };
};

/**
 * The executor commands of the Session a chat shows, its list read while it
 * shows (`harnessToolsOf`); none without a Session or outside a Node's
 * page.
 */
export const useHarnessCommands = (
  sessionId: string | undefined,
): HarnessTools | undefined => {
  const commands = useChatTools()?.commands;
  const watch = commands?.watch;
  useEffect(
    () =>
      watch === undefined || sessionId === undefined
        ? undefined
        : watch(sessionId),
    [sessionId, watch],
  );
  return commands === undefined || sessionId === undefined
    ? undefined
    : harnessToolsOf(commands, sessionId);
};

/** A refusal the composer shows before a send, with its Try again. */
export type ShownRefusal = PlacementRefusal & {
  readonly onRetry: () => void;
};

/**
 * Whether the Node would refuse the Sessions a draft's first message starts
 * (one per executor), read while the draft shows: the first refusal, or
 * none while the Node has room, before its answer, or outside a Node's page.
 * A read that fails refuses nothing, so the page never blocks a send on it.
 */
export const usePlacementRefusal = (
  executors: readonly string[] | undefined,
): ShownRefusal | undefined => {
  const tools = useChatTools();
  const watch = tools?.watchPlacement;
  const key =
    executors === undefined || executors.length === 0
      ? undefined
      : executors.join("\n");
  useEffect(
    () =>
      key === undefined || watch === undefined
        ? undefined
        : watch(key.split("\n")),
    [key, watch],
  );
  if (tools === undefined || key === undefined) return undefined;
  const refusal = key
    .split("\n")
    .map((executor) => tools.refusals.get(executor))
    .find((found) => found !== undefined);
  return refusal === undefined
    ? undefined
    : { ...refusal, onRetry: tools.checkPlacementAgain };
};
