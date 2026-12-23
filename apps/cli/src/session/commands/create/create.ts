import type { SessionCreateResult } from "@maiaos/sdk";
import { Effect } from "effect";

import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  LABEL_OPTION,
  type ParsedOptions,
  parseOptionsWith,
  requireOneLabelPerOption,
  requirePositionals,
} from "../../../command-line/index.js";
import { takeDodLines } from "../../../goal/index.js";
import type { CreateSessionInput } from "../../client/index.js";
import { readFirstGoal } from "../../creation/index.js";
import { writeSessionResult } from "../../output/index.js";

import {
  readSessionCreateOptions,
  readSessionSelection,
  requireOneSelection,
  SESSION_CREATE_OPTIONS,
} from "./options.js";
import {
  runSessionTasks,
  type SessionTaskSource,
  type SessionTasksRequest,
} from "./tasks.js";

const summarizeSessionCreation = (result: SessionCreateResult) => ({
  ...(result.session.containment === undefined
    ? {}
    : { containment: result.session.containment }),
  ...(result.session.permission === undefined
    ? {}
    : { permission: result.session.permission }),
  ...(result.session.agentDefinitionRef === undefined
    ? {}
    : { agentDefinitionRef: result.session.agentDefinitionRef }),
  ...(result.session.executor === undefined
    ? {}
    : { executor: result.session.executor }),
  delivery: result.delivery,
  receipt: result.receipt,
  revision: result.session.revision,
  sessionId: result.session.id,
  state: result.session.state,
  ...(result.session.labels === undefined
    ? {}
    : { labels: result.session.labels }),
  ...(result.session.title === undefined
    ? {}
    : { title: result.session.title }),
  workspaceId: result.session.workspaceId,
  workspaceRevision: result.session.workspaceRevision,
  ...(result.session.worktree === undefined
    ? {}
    : { worktree: result.session.worktree }),
});

const TASK_OPTIONS = new Set([
  ...SESSION_CREATE_OPTIONS,
  "--from-file",
  "--text",
  "--project",
  "--workspace",
]);

/** `--from-file` makes one Session per line, so an option that names one Session cannot apply. */
const requireOneSessionOptions = (
  options: ReadonlyMap<string, string>,
): void => {
  if (options.has("--title") || options.has("--name"))
    throw new CliArgumentError(
      "Option '--title' or '--name' names one Session; with '--from-file' each Session takes its task's first line.",
    );
  if (options.has("--label"))
    throw new CliArgumentError(
      "Option '--label' labels one Session; it cannot be used with '--from-file'.",
    );
  if (options.has("--branch"))
    throw new CliArgumentError(
      "Option '--branch' names one Session's branch; it cannot be used with '--from-file'.",
    );
};

const taskSource = (parsed: ParsedOptions): SessionTaskSource | undefined => {
  const file = parsed.options.get("--from-file");
  const message = parsed.options.get("--text");
  const stdin = parsed.flags.has("--prompt-stdin");
  if (
    [file, message, stdin ? "" : undefined].filter(
      (value) => value !== undefined,
    ).length > 1
  )
    throw new CliArgumentError(
      "Use one of '--text', '--prompt-stdin' or '--from-file'.",
    );
  if (file !== undefined) {
    requireOneSessionOptions(parsed.options);
    return { kind: "file", path: file };
  }
  if (message !== undefined) return { kind: "message", text: message };
  return stdin ? { kind: "stdin" } : undefined;
};

/**
 * The Workspace a task batch names, if any, or a Project. Without either,
 * the CLI's reference resolution has filled in the working directory's
 * Workspace or Project before this reads. A command ID names one Session, so
 * it needs one task: `--text` or `--prompt-stdin`.
 */
const readTaskWorkspace = (
  parsed: ParsedOptions,
  source: SessionTaskSource,
): string | undefined => {
  requirePositionals(parsed.positionals, 0);
  const named = parsed.options.get("--workspace");
  if ((named === undefined) === !parsed.options.has("--project"))
    throw new CliArgumentError(
      "Name one Workspace with '--workspace', or a Project with '--project'.",
    );
  if (parsed.options.has("--agent-definition"))
    throw new CliArgumentError(
      "Option '--agent-definition' does not apply to Session tasks.",
    );
  if (parsed.options.has("--command-id") && source.kind === "file")
    throw new CliArgumentError(
      "Option '--command-id' names one Session; use it with '--text' or '--prompt-stdin'.",
    );
  return named;
};

/**
 * `--text`, `--prompt-stdin` and `--from-file` create, start and send a
 * first turn to each Session, in the named Workspace or the Project's
 * default. A create that names no harness, account, Agent or definition
 * takes the person's last-used one in the Project, which the Node keeps
 * (UXF-8-r1); a lone `--model` or `--effort` changes that field of it.
 */
const readSessionTasks = (
  parsed: ParsedOptions,
  source: SessionTaskSource,
): SessionTasksRequest => {
  const workspaceId = readTaskWorkspace(parsed, source);
  const projectId = parsed.options.get("--project");
  const commandId = parsed.options.get("--command-id");
  const { workspaceId: _placeholder, ...selection } = readSessionSelection(
    parsed,
    workspaceId ?? "workspace_default",
  );
  requireOneSelection({ ...selection, workspaceId: _placeholder }, true);
  return {
    ...(commandId === undefined ? {} : { commandId }),
    defaults: true,
    ...(projectId === undefined ? {} : { projectId }),
    selection,
    source,
    ...(workspaceId === undefined ? {} : { workspaceId }),
  };
};

const SESSION_CREATE_PARSE = {
  allowed: TASK_OPTIONS,
  allowedFlags: new Set([
    "--host-authority",
    "--no-wake-on-child-settle",
    "--prompt-stdin",
    "--wake-on-child-settle",
  ]),
  repeatable: LABEL_OPTION,
};

/** Creates one Session from the options read and prints it. */
const createOneSession = (input: CreateSessionInput, context: CommandContext) =>
  Effect.map(context.dependencies.createSession(input), (result) =>
    writeSessionResult(result, context, (value) => ({
      command: "session.create",
      result: summarizeSessionCreation(value),
    })),
  );

/** `maia session create`. */
export const runSessionCreate = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  const { lines, rest } = takeDodLines(tokens);
  requireOneLabelPerOption(rest);
  const parsed = parseOptionsWith(rest, SESSION_CREATE_PARSE);
  const source = taskSource(parsed);
  const plan:
    | { readonly create: CreateSessionInput }
    | { readonly tasks: SessionTasksRequest } =
    source === undefined
      ? { create: readSessionCreateOptions(parsed) }
      : { tasks: readSessionTasks(parsed, source) };
  const goal = readFirstGoal(parsed, lines);
  return "tasks" in plan
    ? runSessionTasks(
        { ...plan.tasks, selection: { ...plan.tasks.selection, ...goal } },
        context,
      )
    : createOneSession({ ...plan.create, ...goal }, context);
};
