import {
  connectionModelIdSchema,
  sessionAcceptsModel,
  sessionBaseRefSchema,
  sessionBranchNameSchema,
  sessionCreateParametersSchema,
  sessionEffortLevels,
  sessionExecutorKindSchema,
} from "@maiaos/sdk";

import {
  CliArgumentError,
  type ParsedOptions,
  readLabels,
  readPermission,
  readSessionRole,
  readSessionTitle,
  requirePositionals,
} from "../../../command-line/index.js";
import type { CreateSessionInput } from "../../client/index.js";
import { readEffort } from "../../marks/index.js";

export const SESSION_CREATE_OPTIONS = new Set([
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

export const readSessionCreateOptions = (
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
export const requireOneSelection = (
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
export const readSessionSelection = (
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
export const readExecutorKind = (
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
