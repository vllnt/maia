import {
  type LocalNodeCallResult,
  mergeNodePages,
  type NodeAnswer,
  type Session,
  type SessionCreateResult,
  type SessionInboxAckResult,
  type SessionInboxCheckResult,
  type SessionListResult,
  type SessionMessageSendResult,
  type SessionPlacementShowResult,
  type SessionResumeResult,
  type SessionStartResult,
  type SessionStopResult,
} from "@maiaos/sdk";
import {
  connectionModelIdSchema,
  MAX_SESSION_INBOX_CHECK_LIMIT,
  MAX_SESSION_MESSAGE_BODY_BYTES,
  MAX_SESSION_OBSERVE_IDS,
  MAX_SESSION_SETTLED_IDLE_SECONDS,
  MAX_SESSION_STALL_AFTER_SECONDS,
  MIN_SESSION_STALL_AFTER_SECONDS,
  sessionAcceptsModel,
  sessionBaseRefSchema,
  sessionBranchNameSchema,
  sessionCreateParametersSchema,
  sessionEffortLevels,
  sessionExecutorKindSchema,
} from "@maiaos/sdk";
import { Clock, Effect } from "effect";

import {
  everyNode,
  everyNodeName,
  formatMerged,
  listEach,
  writeMerged,
} from "../address-space/index.js";
import {
  cell,
  CliArgumentError,
  type CliDependencies,
  type CommandContext,
  type CommandEffect,
  exitCodeOf,
  formatRows,
  LABEL_OPTION,
  LOCAL_NODE,
  type ParsedOptions,
  parseOptions,
  parseOptionsWith,
  readCursor,
  readDuration,
  readExpectedRevision,
  readLabels,
  readOptionalRevision,
  readPageSize,
  readPermission,
  readSessionRole,
  readSessionTitle,
  readWaitTimeoutSeconds,
  reportError,
  requireOneLabelPerOption,
  requirePositionals,
  writeNodeResult,
  writeSuccess,
} from "../command-line/index.js";
import { runEditorOpen } from "../editor/index.js";
import { freshnessOf } from "../fleet/index.js";
import { takeDodLines } from "../goal/index.js";
import {
  changeAtRevision,
  type CliNodeEffect,
  type CliNodeResult,
} from "../local-node/index.js";

import type {
  CreateSessionInput,
  ListSessionsInput,
  StartSessionInput,
} from "./client.js";
import {
  defaultsHint,
  runSessionTasks,
  type SessionTaskSource,
  type SessionTasksRequest,
} from "./create-tasks.js";
import { readFirstGoal } from "./creation/index.js";
import { readEffort } from "./marks/index.js";
import {
  formatMergedSessions,
  formatSessionResult,
  formatSessionShow,
  writeSessionResult,
} from "./output/index.js";
import {
  hitCells,
  NO_MATCH,
  readSessionSearch,
  searchOn,
  type SessionSearchPage,
  writeSearch,
} from "./search/index.js";
import {
  cancelChildren,
  type ChildStop,
  readResumeParent,
  reconcileChildren,
  resumeSupervised,
  runSessionSpawn as runSpawn,
  type SupervisionRoute,
} from "./spawn/index.js";

const EXIT_DEADLINE = 74;

const SESSION_CREATE_OPTIONS = new Set([
  "--agent",
  "--base",
  "--branch",
  "--command-id",
  "--connection",
  "--cwd",
  "--effort",
  "--goal",
  "--harness",
  "--label",
  "--mcp",
  "--model",
  "--name",
  "--permission",
  "--agent-definition",
  "--agent-definition-version",
  "--agent-definition-digest",
  "--role",
  "--title",
  "--tools",
]);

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

const summarizeSessionLifecycle = (
  result: SessionResumeResult | SessionStartResult | SessionStopResult,
) => ({
  delivery: result.delivery,
  receipt: result.receipt,
  revision: result.session.revision,
  sessionId: result.session.id,
  state: result.session.state,
});

const readSessionEventPageSize = (value: string | undefined): number => {
  if (value === undefined) return 20;
  if (!/^(?:[1-9]|[12]\d|3[0-2])$/u.test(value)) {
    throw new CliArgumentError(
      "Option '--limit' must be an integer from 1 to 32 for session events.",
    );
  }
  return Number(value);
};

const readSessionCreateOptions = (
  parsed: ParsedOptions,
): CreateSessionInput => {
  requirePositionals(parsed.positionals, 0);
  const workspaceId = parsed.options.get("--workspace");
  if (workspaceId === undefined)
    throw new CliArgumentError(
      parsed.options.has("--project")
        ? "Option '--project' needs '--text', '--prompt-stdin' or '--from-file'; name a Workspace with '--workspace' otherwise."
        : "Option '--workspace' is required.",
    );
  const input = readSessionSelection(parsed, workspaceId);
  const definition = readDefinitionSelection(parsed.options, input);
  requireOneSelection({ ...input, ...definition });
  return { ...input, ...definition };
};

/**
 * A gateway connection takes `--harness`; otherwise one selection. With
 * `defaulted`, the Node's default may supply the account a lone `--model`,
 * `--effort` or `--base` applies to (UXF-8-r1) when the create names no
 * harness, account, Agent or definition; with one named, the SDK applies no
 * default.
 */
const requireOneSelection = (
  input: CreateSessionInput,
  defaulted = false,
): void => {
  if (
    input.definitionRef !== undefined &&
    (input.connectionId !== undefined || input.executor !== undefined)
  )
    throw new CliArgumentError(
      "Use one of '--connection', '--harness' or '--agent-definition'.",
    );
  const fromDefault =
    defaulted &&
    input.agentId === undefined &&
    input.connectionId === undefined &&
    input.definitionRef === undefined &&
    input.executor === undefined;
  requireModelSelection(input, fromDefault);
  requireSupportedEffort(input, fromDefault);
  requireBaseSelection(input, fromDefault);
};

/** A worktree is for a Codex or Claude Code worker: a named one, an Agent's or the default's. */
const requireBaseSelection = (
  { agentId, baseRef, connectionId, executor }: CreateSessionInput,
  defaulted: boolean,
): void => {
  if (baseRef === undefined || defaulted) return;
  if (
    agentId === undefined &&
    connectionId === undefined &&
    executor === undefined
  )
    throw new CliArgumentError(
      "Option '--base' needs '--agent', '--connection' or '--harness'.",
    );
};

/** The Node checks an account's kind; this checks a named executor kind. The executor decides which models it serves. */
const requireModelSelection = (
  { connectionId, executor, model }: CreateSessionInput,
  defaulted: boolean,
): void => {
  if (model === undefined) return;
  if (!connectionModelIdSchema.safeParse(model).success)
    throw new CliArgumentError(
      "Option '--model' must be a model id of up to 256 letters, digits and '._:/@-', starting with a letter or digit.",
    );
  if (connectionId !== undefined) return;
  if (executor === undefined && defaulted) return;
  if (executor === undefined)
    throw new CliArgumentError(
      "Option '--model' needs '--connection' or '--harness'.",
    );
  if (!sessionAcceptsModel(executor))
    throw new CliArgumentError(`The ${executor} executor takes no model.`);
};

/** The Node checks an account's kind; this checks a named executor kind. */
const requireSupportedEffort = (
  { connectionId, effort, executor }: CreateSessionInput,
  defaulted: boolean,
): void => {
  if (effort === undefined) return;
  if (connectionId === undefined && executor === undefined && !defaulted)
    throw new CliArgumentError(
      "Option '--effort' needs '--connection' or '--harness'.",
    );
  const levels = executor === undefined ? [] : sessionEffortLevels(executor);
  if (executor !== undefined && !levels.includes(effort))
    throw new CliArgumentError(
      levels.length === 0
        ? `The ${executor} executor declares no effort levels.`
        : `Executor ${executor} supports effort ${levels.join(", ")}.`,
    );
};

/** What an Agent definition already fixes: its harness, Connection, model and effort. */
const AGENT_FIXED_OPTIONS = [
  "--agent-definition",
  "--agent-definition-digest",
  "--agent-definition-version",
  "--connection",
  "--effort",
  "--harness",
  "--model",
] as const;

const readAgentId = (
  options: ReadonlyMap<string, string>,
): Pick<CreateSessionInput, "agentId"> => {
  const agentId = options.get("--agent");
  if (agentId === undefined) return {};
  const clash = AGENT_FIXED_OPTIONS.find((option) => options.has(option));
  if (clash !== undefined)
    throw new CliArgumentError(
      `Option '--agent' fixes the harness, Connection, model and effort; drop '${clash}'.`,
    );
  return { agentId };
};

/**
 * `--wake-on-child-settle` / `--no-wake-on-child-settle`: whether each ended
 * turn of a child queues one turn on this Session (SELF-3). Without either,
 * the Node turns it on for an orchestrator (D-480).
 */
const readWakeOnChildSettle = (
  flags: ParsedOptions["flags"],
): Pick<CreateSessionInput, "wakeOnChildSettle"> => {
  const on = flags.has("--wake-on-child-settle");
  const off = flags.has("--no-wake-on-child-settle");
  if (on && off)
    throw new CliArgumentError(
      "Pass '--wake-on-child-settle' or '--no-wake-on-child-settle', not both.",
    );
  if (on) return { wakeOnChildSettle: true };
  return off ? { wakeOnChildSettle: false } : {};
};

/** The command, account or executor kind, model, role, base ref and branch a create names. */
const readSessionSelection = (
  { flags, options }: ParsedOptions,
  workspaceId: string,
): CreateSessionInput => {
  const agent = readAgentId(options);
  const commandId = options.get("--command-id");
  const connectionId = options.get("--connection");
  const executor = readExecutorKind(options.get("--harness"));
  const effort = readEffort(options.get("--effort"));
  const cwd = options.get("--cwd");
  const model = options.get("--model");
  const title = readSessionTitle(options);
  const selection = {
    ...agent,
    ...(commandId === undefined ? {} : { commandId }),
    ...(connectionId === undefined ? {} : { connectionId }),
    ...(cwd === undefined ? {} : { cwd }),
    ...(effort === undefined ? {} : { effort }),
    ...(executor === undefined ? {} : { executor }),
    ...(model === undefined ? {} : { model }),
    ...readLabels(options.get("--label")),
    ...readToolSelection(options),
    ...readSessionRole(options.get("--role")),
    ...(title === undefined ? {} : { title }),
    ...readHostAuthority({ flags, options }),
    ...readWakeOnChildSettle(flags),
    workspaceId,
  };
  return { ...selection, ...readWorktreeOptions(options) };
};

/** The tool groups `--tools` names, checked against `session.create`'s own schema before any request. */
const readToolGroups = (value: string): CreateSessionInput["tools"] => {
  const checked = sessionCreateParametersSchema.safeParse({
    commandId: "command_cli",
    expectedRevision: "0",
    tools: value.split(","),
    workspaceId: "workspace_cli",
  });
  if (!checked.success || checked.data.tools === undefined)
    throw new CliArgumentError(
      "Option '--tools' takes distinct tool group IDs, comma-separated, such as 'board,mailbox'.",
    );
  return checked.data.tools;
};

/**
 * The groups and servers a Session starts with, each comma-separated, such
 * as `--tools board,mailbox --mcp docs`; the Node checks each server name.
 */
const readToolSelection = (
  options: ParsedOptions["options"],
): Pick<CreateSessionInput, "mcpServers" | "tools"> => {
  const tools = options.get("--tools");
  const servers = options.get("--mcp");
  return {
    ...(servers === undefined ? {} : { mcpServers: servers.split(",") }),
    ...(tools === undefined ? {} : { tools: readToolGroups(tools) }),
  };
};

/** The permission the schema accepts for the executor, or undefined when no vendor defines it. */
const validPermission = (
  permission: string,
  executor: CreateSessionInput["executor"],
): CreateSessionInput["permission"] => {
  const valid = sessionCreateParametersSchema.safeParse({
    commandId: "command_validate",
    ...(executor === undefined
      ? { connectionId: "connection_validate" }
      : { executor }),
    expectedRevision: "0",
    hostAuthority: true,
    permission,
    workspaceId: "workspace_validate",
  });
  return valid.success ? valid.data.permission : undefined;
};

/**
 * `--host-authority` opts one executor Session out of the Maia sandbox
 * (D-198); `--permission` passes the vendor's permission mode or approval
 * policy and means nothing without it. The Node refuses the mode unless its
 * owner enabled it.
 */
const readHostAuthority = ({
  flags,
  options,
}: Pick<ParsedOptions, "flags" | "options">): Pick<
  CreateSessionInput,
  "hostAuthority" | "permission"
> => {
  const permission = options.get("--permission");
  if (!flags.has("--host-authority")) {
    if (permission !== undefined)
      throw new CliArgumentError(
        "Option '--permission' needs '--host-authority'.",
      );
    return {};
  }
  if (options.has("--base"))
    throw new CliArgumentError(
      "Option '--host-authority' runs in an existing '--cwd', not a Maia worktree; drop '--base'.",
    );
  if (!options.has("--connection") && !options.has("--harness"))
    throw new CliArgumentError(
      "Option '--host-authority' needs '--connection' or '--harness'.",
    );
  return {
    hostAuthority: true,
    ...readPermission(permission, (value) =>
      validPermission(value, readExecutorKind(options.get("--harness"))),
    ),
  };
};

/** `--base` and `--branch`: the worktree of a coding Session. */
const readWorktreeOptions = (
  options: ReadonlyMap<string, string>,
): Pick<CreateSessionInput, "baseRef" | "branch"> => {
  const baseRef = readBaseRef(options.get("--base"));
  const branch = readBranch(options.get("--branch"), baseRef);
  return {
    ...(baseRef === undefined ? {} : { baseRef }),
    ...(branch === undefined ? {} : { branch }),
  };
};

/**
 * `--base` makes a coding Session: its own worktree from that branch, tag or
 * commit; a Codex or Claude Code worker gets one, a Maia agent does not.
 */
const readBaseRef = (value: string | undefined): string | undefined => {
  if (value === undefined) return;
  if (sessionBaseRefSchema.safeParse(value).success) return value;
  throw new CliArgumentError(
    "Option '--base' must name a branch, tag or commit without ranges, revision suffixes or a leading dash.",
  );
};

/**
 * `--branch` names the new branch of the `--base` worktree; the Node names it
 * after the Workspace when absent and refuses a branch that already exists.
 */
const readBranch = (
  value: string | undefined,
  baseRef: string | undefined,
): string | undefined => {
  if (value === undefined) return;
  if (baseRef === undefined)
    throw new CliArgumentError("Option '--branch' needs '--base'.");
  if (sessionBranchNameSchema.safeParse(value).success) return value;
  throw new CliArgumentError(
    "Option '--branch' must be 'maia/<name>' of up to 160 characters: letters, digits, '_', '-' and single inner dots, not ending in '.lock'.",
  );
};

/** `--harness` names an executor id for the Node to pick an account for; this checks the id format, the Node its registration. */
const readExecutorKind = (
  value: string | undefined,
): CreateSessionInput["executor"] => {
  if (value === undefined) return value;
  const valid = sessionExecutorKindSchema.safeParse(value);
  if (valid.success) return valid.data;
  throw new CliArgumentError(
    "Option '--harness' must be an executor id: lowercase letters, digits and dashes, starting with a letter, such as codex-cli or claude-code.",
  );
};

const readDefinitionSelection = (
  options: ReadonlyMap<string, string>,
  input: CreateSessionInput,
): Pick<CreateSessionInput, "definitionRef"> => {
  const key = options.get("--agent-definition");
  const version = options.get("--agent-definition-version");
  const contentDigest = options.get("--agent-definition-digest");
  if (
    key === undefined &&
    version === undefined &&
    contentDigest === undefined
  ) {
    return {};
  }
  const validated = sessionCreateParametersSchema.safeParse({
    ...input,
    commandId: input.commandId ?? "command_validate",
    definitionRef: { contentDigest, key, version },
    expectedRevision: "0",
  });
  if (!validated.success) {
    throw new CliArgumentError(
      "Agent definition selection requires valid '--agent-definition', '--agent-definition-version', and '--agent-definition-digest' together.",
    );
  }
  return { definitionRef: validated.data.definitionRef };
};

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

/** `--settled [--idle-for <duration>]`; an idle time alone has nothing to apply to. */
const readSettled = ({
  flags,
  options,
}: ParsedOptions): Pick<ListSessionsInput, "idleForSeconds" | "settled"> => {
  const idleFor = options.get("--idle-for");
  if (!flags.has("--settled")) {
    if (idleFor !== undefined)
      throw new CliArgumentError("Use '--idle-for' with '--settled'.");
    return {};
  }
  return {
    ...(idleFor === undefined
      ? {}
      : {
          idleForSeconds: readDuration(idleFor, "--idle-for", {
            max: MAX_SESSION_SETTLED_IDLE_SECONDS,
            min: 1,
          }),
        }),
    settled: true,
  };
};

/** A list names one Project with `--project`, or every Project with `--all` or its alias `--all-nodes`. */
const requireOneScope = (
  projectId: string | undefined,
  flags: ReadonlySet<string>,
) => {
  const everyProject = flags.has("--all") || flags.has("--all-nodes");
  if ((projectId === undefined) === !everyProject)
    throw new CliArgumentError(
      "Use one of '--project', '--all' or '--all-nodes'.",
    );
};

/** `--parent <session-id>` keeps the direct children of that Session. */
const readParent = (
  options: ParsedOptions["options"],
): Pick<ListSessionsInput, "parentSessionId"> => {
  const parentSessionId = options.get("--parent");
  return parentSessionId === undefined ? {} : { parentSessionId };
};

/** The `--attention` and `--snoozed` filters as the list takes them. */
const readListFlags = (flags: ReadonlySet<string>) => ({
  ...(flags.has("--attention") ? { attention: true as const } : {}),
  ...(flags.has("--snoozed") ? { snoozed: true as const } : {}),
});

/**
 * The person's list without the Sessions they snoozed, unless `--snoozed`
 * asked for those alone. It leaves them out here, from `snoozedUntil`, so a
 * Node of an older release still takes the request it knows.
 */
const keptOf =
  (input: { readonly snoozed?: true }) =>
  (
    result: CliNodeResult<SessionListResult>,
  ): CliNodeResult<SessionListResult> =>
    input.snoozed === true || !result.ok
      ? result
      : {
          ...result,
          value: {
            ...result.value,
            items: result.value.items.filter(
              ({ snoozedUntil }) => snoozedUntil === undefined,
            ),
          },
        };

const SESSION_LIST_FLAGS = new Set([
  "--all",
  "--all-nodes",
  "--attention",
  "--settled",
  "--snoozed",
]);

/** One Project with `--project`, or the whole Node with `--all` (or `--all-nodes`), filtered. */
const readSessionList = (tokens: readonly string[]): ListSessionsInput => {
  requireOneLabelPerOption(tokens);
  const parsed = parseOptionsWith(tokens, {
    allowed: new Set([
      "--after",
      "--idle-for",
      "--label",
      "--limit",
      "--parent",
      "--project",
      "--state",
    ]),
    allowedFlags: SESSION_LIST_FLAGS,
    repeatable: LABEL_OPTION,
  });
  requirePositionals(parsed.positionals, 0);
  const projectId = parsed.options.get("--project");
  requireOneScope(projectId, parsed.flags);
  const states = parsed.options.get("--state")?.split(",");
  return {
    afterCursor: readCursor(parsed.options.get("--after")),
    ...readSettled(parsed),
    limit: readPageSize(parsed.options.get("--limit")),
    ...readLabels(parsed.options.get("--label")),
    ...readParent(parsed.options),
    ...(projectId === undefined ? {} : { projectId }),
    ...readListFlags(parsed.flags),
    ...(states === undefined ? {} : { states }),
  };
};

const writeSessionList = (
  result: CliNodeResult<SessionListResult>,
  context: CommandContext,
): number =>
  writeSessionResult(result, context, (value) => ({
    command: "session.list",
    result: value,
  }));

/**
 * `maia session list`: one Node's Sessions as before, or, with `--all` or
 * `--all-nodes`, without `--node` and with remote Nodes, every Node's, each
 * labeled with its Node and marked `unknown` when it did not answer. A Project's Sessions are on the Node its route chose.
 */
export const runSessionList = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const input = readSessionList(tokens);
    const kept = keptOf(input);
    if (input.projectId !== undefined)
      return writeSessionList(
        kept(yield* context.dependencies.listSessions(input)),
        context,
      );
    return yield* listEach<SessionListResult>(context, {
      merged: (answers) => writeMergedSessions(context, answers),
      paged: input.afterCursor !== "0",
      read: (dependencies) =>
        Effect.map(dependencies.listSessions(input), kept),
      sole: (result) => writeSessionList(result, context),
    });
  });

/** Every Node's Sessions and attention, each labeled with its Node. */
const writeMergedSessions = (
  context: CommandContext,
  answers: readonly NodeAnswer<SessionListResult>[],
): number => {
  const { items, nodes } = mergeNodePages(answers);
  const attention = answers.flatMap(({ node, result }) =>
    result.ok
      ? (result.value.attention ?? []).map((item) => ({ ...item, node }))
      : [],
  );
  const result = {
    ...(attention.length === 0 ? {} : { attention }),
    items,
    method: "session.list" as const,
    nodes,
  };
  return writeMerged(
    context,
    { command: "session.list" as const, result },
    formatMergedSessions,
  );
};

/**
 * `maia session search`: one Node's page as before, or, without `--node`,
 * `--project` or `--after` and with remote Nodes, every Node's hits, each
 * labeled with its Node and in that Node's order, then every Node searched
 * and each one that did not answer. A Project's hits are on the Node its
 * route chose; a cursor pages one Node.
 */
export const runSessionSearch = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  const input = readSessionSearch(tokens);
  if (context.dependencies.searchSessions === undefined)
    throw new CliArgumentError("Session search is unavailable.");
  const read = searchOn(input);
  const sole = writeSearch(context, input);
  if (input.projectId !== undefined)
    return Effect.map(read(context.dependencies), sole);
  return listEach<SessionSearchPage>(context, {
    merged: (answers) => writeMergedSearch(context, answers),
    paged: input.afterCursor !== undefined,
    read,
    sole,
  });
};

/** Every Node's hits under a NODE column, each Node's next page or failure, then the Nodes searched. */
const writeMergedSearch = (
  context: CommandContext,
  answers: readonly NodeAnswer<SessionSearchPage>[],
): number =>
  writeMerged(
    context,
    {
      command: "session.search" as const,
      result: { ...mergeNodePages(answers), method: "session.search" as const },
    },
    ({ result }) =>
      `${formatMerged(result, hitCells, {
        empty: NO_MATCH,
        headers: ["SESSION", "MATCH", "SNIPPET"],
      })}searched: ${result.nodes.map(({ node }) => node).join(", ")}\n`,
  );

/** One Node's placement and whether its host reading is still live (N1's reading states; a Node that gave none is `unknown`, never listed here). */
type Placed = SessionPlacementShowResult & {
  readonly reading: "live" | "stale";
};

const PLACEMENT_TABLE = {
  empty: "No Nodes answered.",
  headers: [
    "EXECUTOR",
    "READY",
    "LOGIN",
    "ACCOUNTS",
    "ACTIVE",
    "LOAD/CPU",
    "MEM FREE",
    "DISK FREE",
    "READING",
    "LIMIT",
    "REASON",
  ],
};

const percentCell = (value: number | undefined): string =>
  value === undefined ? "-" : `${value.toFixed(0)}%`;

const figure = (value: number): string => String(Math.round(value * 100) / 100);

/**
 * The limit that refuses, with its units: a host reading against its limit,
 * the active Sessions against theirs, else what is full or the code.
 */
const limitCell = (refusal: Placed["refusal"]): string => {
  if (refusal === undefined) return "-";
  const { code, measured, required, resource, saturation } = refusal;
  if (measured === undefined || required === undefined)
    return resource === undefined
      ? (saturation ?? code)
      : `${resource} unreadable`;
  if (resource === undefined)
    return `sessions ${figure(measured)}/${figure(required)}`;
  return resource === "cpu"
    ? `cpu ${figure(measured)} load/CPU, max ${figure(required)}`
    : `${resource} ${figure(measured)}% free, min ${figure(required)}%`;
};

const placementRow = ({
  capacity,
  executor,
  login,
  reading,
  ready,
  reason,
  refusal,
}: Placed): string =>
  [
    executor.id,
    ready ? "yes" : "no",
    login,
    String(executor.accounts),
    `${String(capacity.activeSessions)}/${String(capacity.maximumActiveSessions)}`,
    capacity.host?.loadPerCpu.toFixed(2) ?? "-",
    percentCell(capacity.host?.memoryAvailablePercent),
    percentCell(capacity.host?.diskFreePercent),
    reading,
    limitCell(refusal),
    cell(reason ?? "-"),
  ].join("\t");

/** What one Node says of taking a Session of the executor, its host reading dated by this client's clock. */
const readPlacement = (
  { showSessionPlacement }: CliDependencies,
  executor: string,
): CliNodeEffect<Placed> =>
  showSessionPlacement === undefined
    ? Effect.die(new Error("Session placement is unavailable."))
    : Effect.gen(function* () {
        const result = yield* showSessionPlacement({ executor });
        if (!result.ok) return result;
        const now = yield* Clock.currentTimeMillis;
        const { host } = result.value.capacity;
        return {
          ok: true as const,
          value: {
            ...result.value,
            reading:
              host === undefined ? "live" : freshnessOf(host.observedAt, now),
          },
        };
      });

/** Every Node's placement, a row per Node, and each Node that did not answer as `unknown` beside the rows. */
const writeMergedPlacements = (
  context: CommandContext,
  answers: readonly NodeAnswer<Placed>[],
): number => {
  const { items, nodes } = mergeNodePages(
    answers.map(({ node, result }) => ({
      node,
      result: result.ok
        ? { ok: true as const, value: { items: [result.value] } }
        : result,
    })),
  );
  return writeMerged(
    context,
    {
      command: "session.placement.show" as const,
      result: { items, method: "session.placement.show" as const, nodes },
    },
    ({ result }) => formatMerged(result, placementRow, PLACEMENT_TABLE),
  );
};

/**
 * `maia session placement show --harness <executor-id>`: what each Node says
 * of running a Session of that executor, so a person picks the Node with
 * `session create --node <name>`. It asks every Node, or the one `--node`
 * names, and writes nothing. Maia never places a Session itself, and a Node
 * that did not answer is `unknown`, never ready.
 */
export const runSessionPlacementShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  const parsed = parseOptions(tokens, new Set(["--harness"]));
  requirePositionals(parsed.positionals, 0);
  const executor = readExecutorKind(parsed.options.get("--harness"));
  if (executor === undefined)
    throw new CliArgumentError("Option '--harness' is required.");
  return listEach<Placed>(context, {
    merged: (answers) => writeMergedPlacements(context, answers),
    paged: false,
    read: (dependencies) => readPlacement(dependencies, executor),
    sole: (result) =>
      writeNodeResult(result, context, {
        toResult: (value) => ({
          command: "session.placement.show" as const,
          result: value,
        }),
        toText: ({ result }) =>
          formatRows([result], placementRow, PLACEMENT_TABLE),
      }),
  });
};

/** The one scope the read names; the resolver fills it from the folder when the person names none. */
const defaultsScope = (
  projectId: string | undefined,
  workspaceId: string | undefined,
):
  | undefined
  | { readonly projectId: string }
  | { readonly workspaceId: string } => {
  if (projectId !== undefined)
    return workspaceId === undefined ? { projectId } : undefined;
  return workspaceId === undefined ? undefined : { workspaceId };
};

const describeDefaults = ({
  executor,
  projectId,
}: LocalNodeCallResult<"session.defaults.show">): string =>
  executor === undefined
    ? `${projectId}: no last-used harness yet; name one with '--harness' or '--connection'.`
    : [
        `${projectId}: ${executor.kind} on ${executor.connectionId}`,
        ...(executor.model === undefined ? [] : [`model ${executor.model}`]),
        ...(executor.effort === undefined ? [] : [`effort ${executor.effort}`]),
      ].join(", ");

/**
 * `maia session defaults show`: the harness, account, model and effort that
 * `session create --text` takes in this Project when it names none
 * (UXF-8-r1). The Node keeps them from the person's last Session; it writes
 * nothing.
 */
export const runSessionDefaultsShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set(["--project", "--workspace"]));
    requirePositionals(parsed.positionals, 0);
    const { call } = context.dependencies;
    if (call === undefined)
      return yield* new CliArgumentError("Session defaults are unavailable.");
    const target = defaultsScope(
      parsed.options.get("--project"),
      parsed.options.get("--workspace"),
    );
    if (target === undefined)
      return yield* new CliArgumentError(
        "Name one Workspace with '--workspace', or a Project with '--project'.",
      );
    const result = yield* call("session.defaults.show", target);
    return writeNodeResult(result, context, {
      refusalHint: defaultsHint,
      toResult: (value) => ({
        command: "session.defaults.show" as const,
        result: value,
      }),
      toText: ({ result: value }) => `${describeDefaults(value)}\n`,
    });
  });

export const runSessionShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set());
    requirePositionals(parsed.positionals, 1);
    const sessionId = parsed.positionals[0];
    if (sessionId === undefined) {
      throw new CliArgumentError("The session identifier is missing.");
    }
    const { showSession } = context.dependencies;
    const result = yield* showSession(sessionId, undefined, true);
    return writeSessionResult(result, context, (value) => ({
      command: "session.show",
      result: value,
    }));
  });

const NO_WORKTREE_PATH = {
  code: "resource_not_found",
  message: "The Session has no available worktree path on this Node.",
  retryable: false,
} as const;

export const runSessionOpen = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const { positionals } = parseOptions(tokens, new Set());
    requirePositionals(positionals, 1);
    const sessionId = positionals[0];
    if (sessionId === undefined)
      throw new CliArgumentError("The session identifier is missing.");
    const shown = yield* context.dependencies.showSession(sessionId, true);
    if (!shown.ok) return reportError(shown.error, context);
    const path = shown.value.session.worktree?.path;
    if (path === undefined) return reportError(NO_WORKTREE_PATH, context);
    if (context.node === undefined || context.node === LOCAL_NODE)
      return yield* runEditorOpen(
        ["--session", shown.value.session.id],
        context,
      );
    writeSuccess(
      { command: "session.open", opened: false, path },
      context,
      (output) => output.path,
    );
    return 0;
  });

const readWaitInput = (tokens: readonly string[]) => {
  const parsed = parseOptionsWith(tokens, {
    allowed: new Set(["--activity", "--timeout", "--until"]),
    allowedFlags: new Set(),
    repeatable: new Set(["--activity", "--until"]),
  });
  requirePositionals(parsed.positionals, 1);
  const [sessionId] = parsed.positionals;
  const states = parsed.options.get("--until")?.split(",");
  const activities = parsed.options.get("--activity")?.split(",");
  if (
    sessionId === undefined ||
    (states === undefined && activities === undefined)
  )
    throw new CliArgumentError(
      "Name the Session and the states ('--until') or activities ('--activity') to wait for.",
    );
  return {
    ...(activities === undefined ? {} : { activities }),
    sessionId,
    ...(states === undefined ? {} : { states }),
    timeoutMilliseconds:
      readWaitTimeoutSeconds(parsed.options.get("--timeout")) * 1000,
  };
};

/**
 * `maia session wait <session-id> [--until <state>[,<state>...]] [--activity <activity>[,<activity>...]] [--timeout <duration>]`:
 * blocks until the Session is in any named state or activity (both may repeat); exits
 * 74 when the timeout ends first.
 */
export const runSessionWait = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const input = readWaitInput(tokens);
    const { waitSession } = context.dependencies;
    if (waitSession === undefined)
      throw new CliArgumentError("Session wait is unavailable.");
    const result = yield* waitSession(input);
    const code = writeNodeResult(result, context, {
      toResult: (value) => ({ command: "session.wait", result: value }),
      toText: ({ result: waited }) => formatSessionShow(waited),
    });
    return result.ok && !result.value.satisfied ? EXIT_DEADLINE : code;
  });

/** The Session a lifecycle command names, and its command ID when given. */
const readLifecycleTarget = (
  parsed: ParsedOptions,
): Omit<StartSessionInput, "expectedRevision"> => {
  const sessionId = parsed.positionals[0];
  if (sessionId === undefined) {
    throw new CliArgumentError("The session identifier is missing.");
  }
  const commandId = parsed.options.get("--command-id");
  return { sessionId, ...(commandId === undefined ? {} : { commandId }) };
};

const readLifecycleInput = (parsed: ParsedOptions): StartSessionInput => ({
  ...readLifecycleTarget(parsed),
  expectedRevision: readExpectedRevision(
    parsed.options.get("--expected-revision"),
  ),
});

const parseSessionLifecycle = (
  tokens: readonly string[],
  flags: ReadonlySet<string> = new Set(),
): {
  readonly flags: ReadonlySet<string>;
  readonly input: StartSessionInput;
} => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id", "--expected-revision"]),
    flags,
  );
  requirePositionals(parsed.positionals, 1);
  return { flags: parsed.flags, input: readLifecycleInput(parsed) };
};

const RUNNING_DEADLINE_MILLISECONDS = 120_000;

/** The flags of a wait: `--no-wait` turns it off; `--wait`, its old opt-in on `session start`, changes nothing. */
const WAIT_FLAGS = new Set(["--no-wait", "--wait"]);

/**
 * Whether a start or resume waits for the Session to run, and how long: it
 * waits unless `--no-wait`, for `--timeout` seconds, else two minutes.
 */
const readWait = (parsed: ParsedOptions) => {
  const wait = !parsed.flags.has("--no-wait");
  const timeout = parsed.options.get("--timeout");
  const clash = timeout === undefined ? "--wait" : "--timeout";
  if (!wait && (timeout !== undefined || parsed.flags.has("--wait")))
    throw new CliArgumentError(`Option '${clash}' conflicts with '--no-wait'.`);
  return {
    deadlineMilliseconds:
      timeout === undefined
        ? RUNNING_DEADLINE_MILLISECONDS
        : readDuration(timeout, "--timeout", { max: 3600, min: 1 }) * 1000,
    wait,
  };
};

/** What `session start` names: the Session, the revision when given, and its wait. */
const readStartInput = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id", "--expected-revision", "--timeout"]),
    WAIT_FLAGS,
  );
  requirePositionals(parsed.positionals, 1);
  return {
    ...readWait(parsed),
    named: readOptionalRevision(parsed.options),
    target: readLifecycleTarget(parsed),
  };
};

/** What `session resume` names: the Session at its revision, and its wait. */
const readResumeInput = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id", "--expected-revision", "--timeout"]),
    new Set(["--no-wait"]),
  );
  requirePositionals(parsed.positionals, 1);
  return { ...readWait(parsed), input: readLifecycleInput(parsed) };
};

/**
 * `maia session start <session-id>`: without `--expected-revision` it reads
 * the Session's revision, then starts at it, and returns once the Session runs
 * or stops, as `session resume` does; `--no-wait` returns while it starts.
 */
export const runSessionStart = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const { deadlineMilliseconds, named, target, wait } =
      readStartInput(tokens);
    const { showSession, startSession } = context.dependencies;
    const waiter = waiterOf(context, wait, "start");
    const result = yield* changeAtRevision(named, {
      change: (expectedRevision) =>
        startSession({ ...target, expectedRevision }),
      read: () => showSession(target.sessionId),
      retry: `session start ${target.sessionId}`,
      revisionOf: ({ session }) => ({ ok: true, value: session.revision }),
    });
    if (waiter === undefined || !result.ok)
      return writeSessionResult(result, context, (value) => ({
        command: "session.start",
        result: summarizeSessionLifecycle(value),
      }));
    return yield* waitUntilRunning(result.value, context, {
      deadlineMilliseconds,
      waiter,
    });
  });

type Waiter = NonNullable<
  CommandContext["dependencies"]["awaitSessionRunning"]
>;

/**
 * The wait a start or resume makes, none under `--no-wait`; the CLI refuses
 * a wait it cannot make before any request.
 */
const waiterOf = (
  context: CommandContext,
  wait: boolean,
  verb: "resume" | "start",
): undefined | Waiter => {
  if (!wait) return undefined;
  const { awaitSessionRunning } = context.dependencies;
  if (awaitSessionRunning === undefined)
    throw new CliArgumentError(`Session ${verb} is unavailable.`);
  return awaitSessionRunning;
};

const EXIT_NOT_RUNNING = 70;
const EXIT_STILL_STARTING = 74;

/**
 * The exit of a wait that ended short of a running Session: it stopped,
 * failed or the Node stopped retrying its recovery, else the deadline came.
 */
const exitShortOfRunning = ({ recovery, state }: Session): number =>
  state === "failed" || state.startsWith("stop") || recovery !== undefined
    ? EXIT_NOT_RUNNING
    : EXIT_STILL_STARTING;

/**
 * `session start` and `session resume`: reports the Session once it runs or
 * stops, or its state at the deadline, under the command that sent it.
 */
const waitUntilRunning = (
  started: SessionResumeResult | SessionStartResult,
  context: CommandContext,
  {
    deadlineMilliseconds,
    waiter,
  }: { readonly deadlineMilliseconds: number; readonly waiter: Waiter },
): CommandEffect =>
  Effect.gen(function* () {
    const awaited = yield* waiter({
      deadlineMilliseconds,
      sessionId: started.session.id,
    });
    const code = writeSessionResult(awaited, context, (session) => ({
      command: started.method,
      result: {
        ...summarizeSessionLifecycle(started),
        ...(session.recovery === undefined
          ? {}
          : { recovery: session.recovery }),
        revision: session.revision,
        state: session.state,
      },
    }));
    return code !== 0 || !awaited.ok || awaited.value.state === "running"
      ? code
      : exitShortOfRunning(awaited.value);
  });

const summarizeSessionStop = (
  result: SessionStopResult,
  children?: readonly ChildStop[],
) => ({
  command: "session.stop" as const,
  result: {
    ...summarizeSessionLifecycle(result),
    ...(children === undefined ? {} : { children }),
  },
});

/** Writes a result that lists children; the first child's error fails the command. */
const writeChildOutcomes = (
  output: Parameters<typeof formatSessionResult>[0],
  children: readonly ChildStop[],
  context: CommandContext,
): number => {
  const failed = children.find(({ error }) => error !== undefined)?.error;
  writeSuccess(
    output,
    {
      ...context,
      ...(failed === undefined ? {} : { error: failed, ok: false }),
    },
    formatSessionResult,
  );
  return failed === undefined ? 0 : exitCodeOf(failed);
};

/** The Node the command addresses holds the parent; the Nodes of its subtree are this machine's and the registered ones, by name. */
const supervisionRoute = (
  context: CommandContext,
  names: readonly string[] = [],
): SupervisionRoute => ({
  bindNode: (name) =>
    name === (context.node ?? LOCAL_NODE)
      ? context.dependencies
      : (context.bindNode?.(name) ??
        (name === LOCAL_NODE ? context.dependencies : undefined)),
  names,
  node: context.node ?? LOCAL_NODE,
});

/** The route over every Node this client registered, and the registry's own error as a line when it gave no names. */
const subtreeRoute = (context: CommandContext) =>
  Effect.map(everyNodeName(context), (names) => ({
    route: supervisionRoute(context, names.ok ? names.value : []),
    unread: names.ok ? [] : [{ error: names.error, node: LOCAL_NODE }],
  }));

/**
 * A `stop --children` its Node refused with a conflict asked nothing below
 * the Session. The usual cause is a Session that has stopped already, whose
 * subtree `session reconcile` asks again, so the refusal names that command
 * (D-406).
 * A stop without `--children` comes back as its Node answered it.
 */
const withReconcileHint = (
  result: CliNodeResult<SessionStopResult>,
  { flags, input }: ReturnType<typeof parseSessionLifecycle>,
): CliNodeResult<SessionStopResult> =>
  flags.has("--children") &&
  !result.ok &&
  result.error.code === "storage_conflict"
    ? {
        ...result,
        error: {
          ...result.error,
          message: `${result.error.message} Nothing below it was asked. If it has stopped, run 'maia session reconcile ${input.sessionId}' to stop what runs below it.`,
        },
      }
    : result;

/**
 * Ends a Session's runtime: queued turns fail and in-flight turns settle
 * unknown. With `--children`, once the Session has stopped and so spawns no
 * more, every Session below it that has not ended stops too: its children,
 * theirs, and on down, on every Node and a never-started one included
 * (D-375, D-389). A Node that gives no answer fails the command and the
 * result shows its error; the Node that holds a Session's parent marks it
 * orphaned when its own Node gives no answer by the fleet ask deadline, never
 * counting it as stopped (D-SPAWN). The result names a Session that refuses
 * its stop with its Node's code, and the walk still asks that Node's other
 * Sessions. A stop the Session's own Node refuses asks nothing below it: a
 * Session that has stopped already takes `session reconcile`, which the
 * refusal names.
 */
export const runSessionStop = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const stop = parseSessionLifecycle(tokens, new Set(["--children"]));
    const { flags, input } = stop;
    const { stopSession } = context.dependencies;
    if (stopSession === undefined)
      throw new CliArgumentError("Session stop is unavailable.");
    const result = withReconcileHint(yield* stopSession(input), stop);
    if (!flags.has("--children") || !result.ok)
      return writeSessionResult(result, context, (value) =>
        summarizeSessionStop(value),
      );
    const { route, unread } = yield* subtreeRoute(context);
    const children = [
      ...unread,
      ...(yield* cancelChildren(route, input.sessionId)),
    ];
    return writeChildOutcomes(
      summarizeSessionStop(result.value, children),
      children,
      context,
    );
  });

/** The calls a resume makes, refused before any request when one is missing. */
const resumeCalls = (context: CommandContext, wait: boolean) => {
  const { resumeSession, showSession } = context.dependencies;
  if (resumeSession === undefined)
    throw new CliArgumentError("Session resume is unavailable.");
  return {
    calls: {
      claim: (child: Parameters<typeof readResumeParent>[2]) =>
        readResumeParent(everyNode(context), context.node ?? LOCAL_NODE, child),
      resumeSession,
      showSession,
    },
    waiter: waiterOf(context, wait, "resume"),
  };
};

/**
 * Relaunches a stopped or failed Session, on its recorded thread when it has
 * one. A child carries its parent's children on the other Nodes, read fresh:
 * it counts against the parent's concurrency cap again (D-336). A child its
 * parent's Node marks orphaned waits for `session reconcile` (D-SPAWN).
 * It returns once the Session runs or stops, as `session start` does;
 * `--no-wait` returns while it still recovers.
 */
export const runSessionResume = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const { deadlineMilliseconds, input, wait } = readResumeInput(tokens);
    const { calls, waiter } = resumeCalls(context, wait);
    const result = yield* resumeSupervised(everyNode(context), calls, input);
    if (waiter === undefined || !result.ok)
      return writeSessionResult(result, context, (value) => ({
        command: "session.resume",
        result: summarizeSessionLifecycle(value),
      }));
    return yield* waitUntilRunning(result.value, context, {
      deadlineMilliseconds,
      waiter,
    });
  });

/**
 * `maia session reconcile <parent-session-id>`: once the Node of an orphan
 * below the parent, at any depth (D-389), answers again, reads the orphan's
 * real state there, applies the pending cancel and clears the orphan mark on
 * the Node that holds its own parent, with a receipt (D-236). An orphan whose
 * Node is still silent stays orphaned and fails the command. Below a parent
 * that has ended it asks every Node again and stops what still runs there
 * (D-405),
 * orphan or not: a Session that refuses, or whose Node gives no answer, is
 * named and fails the command, and one that had ended gets no second stop.
 */
export const runSessionReconcile = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const { positionals } = parseOptions(tokens, new Set());
    requirePositionals(positionals, 1);
    const sessionId = positionals[0] ?? "";
    const { route, unread } = yield* subtreeRoute(context);
    const result = yield* reconcileChildren(route, sessionId);
    const output = (children: readonly ChildStop[]) => ({
      command: "session.reconcile" as const,
      result: { children, sessionId },
    });
    if (!result.ok) return writeSessionResult(result, context, output);
    const children = [...unread, ...result.value];
    return writeChildOutcomes(output(children), children, context);
  });

/** `maia session events list --session <session-id>`. */
export const runSessionEventsList = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(
      tokens,
      new Set(["--after", "--limit", "--session"]),
    );
    requirePositionals(parsed.positionals, 0);
    const sessionId = requireSessionOption(parsed.options, "--session");
    const result = yield* context.dependencies.listSessionEvents({
      afterSessionCursor: readCursor(parsed.options.get("--after")),
      limit: readSessionEventPageSize(parsed.options.get("--limit")),
      sessionId,
    });
    return writeSessionResult(result, context, (value) => ({
      command: "session.events.list",
      result: value,
    }));
  });

const readStallAfter = (value: string | undefined): number | undefined =>
  value === undefined
    ? undefined
    : readDuration(value, "--stall-after", {
        max: MAX_SESSION_STALL_AFTER_SECONDS,
        min: MIN_SESSION_STALL_AFTER_SECONDS,
      });

/** Live runtime view of every running Session, or of the named ones. */
export const runSessionObserve = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set(["--stall-after"]));
    if (parsed.positionals.length > MAX_SESSION_OBSERVE_IDS)
      throw new CliArgumentError(
        `Observe at most ${String(MAX_SESSION_OBSERVE_IDS)} Sessions.`,
      );
    const stallAfterSeconds = readStallAfter(
      parsed.options.get("--stall-after"),
    );
    const { observeSessions } = context.dependencies;
    if (observeSessions === undefined)
      throw new CliArgumentError("Session observation is unavailable.");
    const result = yield* observeSessions({
      ...(parsed.positionals.length === 0
        ? {}
        : { sessionIds: parsed.positionals }),
      ...(stallAfterSeconds === undefined ? {} : { stallAfterSeconds }),
    });
    return writeSessionResult(result, context, (value) => ({
      command: "session.observe",
      result: value,
    }));
  });

const requireSessionOption = (
  options: ReadonlyMap<string, string>,
  name: string,
): string => {
  const value = options.get(name);
  if (value !== undefined) return value;
  throw new CliArgumentError(`Option '${name}' is required.`);
};

const requireAttachedFlag = (flags: ReadonlySet<string>): void => {
  if (flags.has("--attached")) return;
  throw new CliArgumentError("Option '--attached' is required.");
};

const summarizeMessageSend = (result: SessionMessageSendResult) => ({
  delivery: result.delivery,
  deliveryId: result.deliveryId,
  mailboxId: result.mailboxId,
  message: {
    createdAt: result.message.createdAt,
    digest: result.message.digest,
    id: result.message.id,
    recipientSessionId: result.message.recipientSessionId,
    senderSessionId: result.message.senderSessionId,
    workspaceId: result.message.workspaceId,
  },
  receipt: result.receipt,
  sequence: result.sequence,
});

const readSessionMessageBody = (context: CommandContext) => {
  if (context.io.stdin === undefined)
    throw new CliArgumentError("Session message body requires standard input.");
  return context.io.stdin({
    label: "Session message body",
    maxBytes: MAX_SESSION_MESSAGE_BODY_BYTES,
    maxChunks: 256,
  });
};

const parseSessionMessageSend = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id", "--session", "--subject"]),
    new Set(["--attached", "--body-stdin"]),
  );
  requirePositionals(parsed.positionals, 0);
  requireAttachedFlag(parsed.flags);
  if (!parsed.flags.has("--body-stdin"))
    throw new CliArgumentError("Option '--body-stdin' is required.");
  const recipientSessionId = requireSessionOption(parsed.options, "--session");
  const commandId = parsed.options.get("--command-id");
  return {
    ...(commandId === undefined ? {} : { commandId }),
    recipientSessionId,
    subject: requireSessionOption(parsed.options, "--subject"),
  };
};

export const runSessionMessageSend = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const input = parseSessionMessageSend(tokens);
    const operation = context.dependencies.sendAttachedSessionMessage;
    if (operation === undefined)
      throw new CliArgumentError("Attached Session messaging is unavailable.");
    const result = yield* operation({
      ...input,
      body: yield* readSessionMessageBody(context),
    });
    return writeSessionResult(result, context, (value) => ({
      command: "session.message.send",
      result: summarizeMessageSend(value),
    }));
  });

const projectInboxDelivery = (
  delivery: SessionInboxCheckResult["deliveries"][number],
) => ({
  attemptCount: delivery.attemptCount,
  deliveryId: delivery.id,
  firstCheckedAt: delivery.firstCheckedAt,
  lastCheckedAt: delivery.lastCheckedAt,
  mailboxId: delivery.mailboxId,
  message: delivery.message,
  sequence: delivery.sequence,
});

const readSessionInboxLimit = (value: string): number => {
  if (!/^\d+$/u.test(value))
    throw new CliArgumentError("Session inbox limit must be an integer.");
  const limit = Number(value);
  if (limit >= 1 && limit <= MAX_SESSION_INBOX_CHECK_LIMIT) return limit;
  throw new CliArgumentError(
    `Session inbox limit must be from 1 to ${String(MAX_SESSION_INBOX_CHECK_LIMIT)}.`,
  );
};

const parseSessionInboxCheck = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--limit"]),
    new Set(["--attached"]),
  );
  requirePositionals(parsed.positionals, 0);
  requireAttachedFlag(parsed.flags);
  const limit = parsed.options.get("--limit");
  return {
    ...(limit === undefined ? {} : { limit: readSessionInboxLimit(limit) }),
  };
};

export const runSessionInboxCheck = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const operation = context.dependencies.checkAttachedSessionInbox;
    if (operation === undefined)
      throw new CliArgumentError("Attached Session inbox is unavailable.");
    const result = yield* operation(parseSessionInboxCheck(tokens));
    return writeSessionResult(result, context, (value) => ({
      command: "session.inbox.check",
      result: {
        count: value.deliveries.length,
        deliveries: value.deliveries.map(projectInboxDelivery),
        mailboxId: value.mailbox.id,
        mailboxRevision: value.mailbox.revision,
      },
    }));
  });

const summarizeInboxAck = (result: SessionInboxAckResult) => ({
  delivery: result.delivery,
  deliveryRecord: {
    acknowledgedAt: result.deliveryRecord.acknowledgedAt,
    acknowledgingSessionId: result.deliveryRecord.acknowledgingSessionId,
    deliveryId: result.deliveryRecord.id,
    mailboxId: result.deliveryRecord.mailboxId,
    messageId: result.deliveryRecord.message.id,
    sequence: result.deliveryRecord.sequence,
  },
  mailboxId: result.mailboxId,
  mailboxRevision: result.mailboxRevision,
  receipt: result.receipt,
});

const parseSessionInboxAck = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id", "--expected-mailbox-revision"]),
    new Set(["--attached"]),
  );
  requirePositionals(parsed.positionals, 1);
  requireAttachedFlag(parsed.flags);
  const deliveryId = parsed.positionals[0];
  if (deliveryId === undefined)
    throw new CliArgumentError("The delivery identifier is missing.");
  const commandId = parsed.options.get("--command-id");
  return {
    ...(commandId === undefined ? {} : { commandId }),
    deliveryId,
    expectedMailboxRevision: readExpectedRevision(
      parsed.options.get("--expected-mailbox-revision"),
    ),
  };
};

export const runSessionInboxAck = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const operation = context.dependencies.acknowledgeAttachedSessionDelivery;
    if (operation === undefined)
      throw new CliArgumentError(
        "Attached Session acknowledgement is unavailable.",
      );
    const result = yield* operation(parseSessionInboxAck(tokens));
    return writeSessionResult(result, context, (value) => ({
      command: "session.inbox.ack",
      result: summarizeInboxAck(value),
    }));
  });

/** `maia session spawn`, given the read of every Node that counts the parent's children for the spawn caps (D-320). */
export const runSessionSpawn = (
  tokens: readonly string[],
  context: CommandContext,
) => runSpawn(tokens, { ...context, everyNode: everyNode(context) });
