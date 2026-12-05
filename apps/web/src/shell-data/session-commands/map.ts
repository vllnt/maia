import { EXECUTOR_IDS } from "@maiaos/protocol/executor";
import type { LocalNodeCallResult } from "@maiaos/sdk";

import type { WriteFailure } from "../../connection";
import type {
  HarnessCommands,
  HarnessEntry,
} from "../../preview-shell/chat-tools";

/** The commands a Session's executor declares, as the Node lists them. */
export type CommandList = LocalNodeCallResult<"session.command.list">;

/** One command of the list. */
export type ListedCommand = CommandList["commands"][number];

/** The Node's sealed preview of one command, which a confirmation repeats under its own command ID. */
export type CommandPreview = LocalNodeCallResult<"session.command.preview">;

type RefusalReason = Extract<ListedCommand, { class: "refused" }>["reason"];

/** What to do in the app instead of a refused command, by what it would change. */
export const REFUSAL_WORDS: Readonly<Record<RefusalReason, string>> = {
  login: "Sign in from Settings › CLIs and accounts.",
  ["mcp-servers"]: "Maia manages this Session's MCP servers.",
  permissions: "Choose permissions when you start a Session.",
  ["working-directory"]: "Start a Session in the folder or worktree you need.",
};

/** The group label over an executor's commands. */
const EXECUTOR_NAMES: Readonly<Record<string, string>> = {
  [EXECUTOR_IDS.claudeCode]: "Claude Code",
  [EXECUTOR_IDS.codex]: "Codex",
};

/** What a runnable command does, for the confirmation; any other runs on the executor in its own way. */
const DOES: Readonly<Record<string, string>> = {
  compact:
    "It summarizes the conversation so far, so the Session keeps working with more room in its context.",
};

const RUNNABLE_SUMMARY = {
  mutating: "Asks before it runs",
  ["read-only"]: "Runs as the next turn",
} as const;

const CUSTOM_SUMMARY = "This Project's own command";

/** One listed command as the menu shows it. */
export const entryOf = (command: ListedCommand): HarnessEntry => {
  switch (command.class) {
    case "custom":
      return {
        class: "custom",
        name: command.name,
        summary: command.description ?? CUSTOM_SUMMARY,
        takesArguments: true,
      };
    case "refused":
      return {
        class: "refused",
        name: command.name,
        summary: REFUSAL_WORDS[command.reason],
        takesArguments: false,
      };
    case "mutating":
    case "read-only":
      return {
        class: command.class,
        name: command.name,
        summary: RUNNABLE_SUMMARY[command.class],
        takesArguments: command.takesArguments !== false,
      };
  }
};

/** The list as the composer's menu takes it, under the executor's name. */
export const harnessOf = (list: CommandList): HarnessCommands => ({
  entries: list.commands.map(entryOf),
  executor: EXECUTOR_NAMES[list.executor] ?? list.executor,
});

/** One sentence on what a command does, for its confirmation. */
export const doesOf = (name: string): string =>
  DOES[name] ?? `It runs /${name} on this Session's executor.`;

/** The command as the person typed it: `/compact` or `/review focus on tests`. */
export const lineOf = (name: string, arguments_?: string): string =>
  arguments_ === undefined ? `/${name}` : `/${name} ${arguments_}`;

/** An operation ID, such as `session.command.list`: never in words a person reads. */
export const OPERATION_ID = /\b[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+\b/u;

export const REFUSED_WORDS =
  "This Session's executor does not take that command now.";
export const CHANGED_WORDS = "The Session changed since you asked. Ask again.";
export const EXPIRED_WORDS =
  "The offer ran out before you chose Run. Ask again.";
export const NO_EXECUTOR_WORDS =
  "This Session has no executor to take a command.";
const GENERIC_WORDS = "The Node did not run the command.";

/** What a refused or failed command says to the person: plain words, never an operation ID or a method. */
export const failureWordsOf = (failure: WriteFailure): string => {
  if (failure.code === "session_command_refused") return REFUSED_WORDS;
  if (failure.code === "command_not_implemented") return NO_EXECUTOR_WORDS;
  if (failure.code === "storage_conflict" || failure.code === "conflict")
    return /expired/iu.test(`${failure.detail ?? ""} ${failure.text}`)
      ? EXPIRED_WORDS
      : CHANGED_WORDS;
  return OPERATION_ID.test(failure.text) ? GENERIC_WORDS : failure.text;
};
