import {
  type AgentsChangePreviewParameters,
  type AgentsDetectParameters,
  type AgentsListParameters,
  type AgentSpec,
  agentSpecSchema,
  type AgentsShowParameters,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  CliArgumentError,
  type ParsedOptions,
  parseOptions,
  readExpectedRevision,
  readPageSize,
  readRevisionOption,
  requirePositionals,
} from "../command-line/input/index.js";
import { commandIdentifier } from "../local-node/index.js";

const SPEC_OPTIONS = [
  "--accountable",
  "--connection",
  "--effort",
  "--harness",
  "--home-session",
  "--instruction",
  "--manager",
  "--mcp",
  "--model",
  "--name",
  "--tools",
] as const;

/** The options each action takes; a revision replaces the whole spec, as a creation sets it. */
export const AGENT_OPTIONS = {
  create: new Set(["--command-id", "--project", ...SPEC_OPTIONS]),
  detect: new Set<string>(),
  disable: new Set(["--command-id", "--expected-revision"]),
  list: new Set(["--after", "--limit", "--project", "--state"]),
  revise: new Set(["--command-id", "--expected-revision", ...SPEC_OPTIONS]),
  show: new Set(["--revision"]),
} as const;

const INVALID_SPEC =
  "The Agent definition is invalid: check '--harness' (claude-code, codex-cli, maia-agent or pi), '--effort' (a vendor harness, at a level it supports), '--model' (needs '--connection'), '--tools' (distinct Session tool groups, comma-separated) and '--mcp' (distinct server names, comma-separated; needs claude-code or codex-cli).";

const required = (options: ReadonlyMap<string, string>, name: string) => {
  const value = options.get(name);
  if (value === undefined)
    throw new CliArgumentError(`Option '${name}' is required.`);
  return value;
};

const present = (key: string, value: string | undefined) =>
  value === undefined ? {} : { [key]: value };

/** A comma-separated list option, such as `--tools board,mailbox`. */
const presentList = (key: string, value: string | undefined) =>
  value === undefined ? {} : { [key]: value.split(",") };

/** The whole spec a creation or revision sets; the protocol schema is its one validator. */
const readSpec = (options: ReadonlyMap<string, string>): AgentSpec => {
  const spec = agentSpecSchema.safeParse({
    accountableActorId: required(options, "--accountable"),
    ...present("connectionId", options.get("--connection")),
    ...present("effort", options.get("--effort")),
    harness: required(options, "--harness"),
    ...present("homeSessionId", options.get("--home-session")),
    instruction: required(options, "--instruction"),
    ...present("managerAgentId", options.get("--manager")),
    ...presentList("mcpServers", options.get("--mcp")),
    ...present("model", options.get("--model")),
    name: required(options, "--name"),
    placement: "local",
    ...presentList("tools", options.get("--tools")),
  });
  if (!spec.success) throw new CliArgumentError(INVALID_SPEC);
  return spec.data;
};

export const readAgentsList = (
  tokens: readonly string[],
): AgentsListParameters => {
  const { options, positionals } = parseOptions(tokens, AGENT_OPTIONS.list);
  requirePositionals(positionals, 0);
  const state = options.get("--state");
  if (state !== undefined && state !== "active" && state !== "disabled")
    throw new CliArgumentError(
      "Option '--state' must be 'active' or 'disabled'.",
    );
  const afterCursor = options.get("--after");
  return {
    ...(afterCursor === undefined ? {} : { afterCursor }),
    limit: readPageSize(options.get("--limit")),
    projectId: required(options, "--project"),
    ...(state === undefined ? {} : { state }),
  };
};

export const readAgentsDetect = (
  tokens: readonly string[],
): AgentsDetectParameters => {
  const { positionals } = parseOptions(tokens, AGENT_OPTIONS.detect);
  requirePositionals(positionals, 0);
  return {};
};

export const readAgentsShow = (
  tokens: readonly string[],
): AgentsShowParameters => {
  const { options, positionals } = parseOptions(tokens, AGENT_OPTIONS.show);
  requirePositionals(positionals, 1);
  const revision = options.get("--revision");
  return {
    agentId: positionals[0] ?? "",
    ...(revision === undefined
      ? {}
      : { revision: readRevisionOption(revision, "--revision") }),
  };
};

/** The command ID is the caller's or a fresh one; the confirmation repeats it. */
const withCommandId = (
  parsed: ParsedOptions,
  change: AgentsChangePreviewParameters["change"],
) =>
  Effect.map(
    commandIdentifier(parsed.options.get("--command-id")),
    (commandId) => ({ change, commandId }),
  );

/** `agents create`: a new Agent in one Project. */
export const readCreateChange = (parsed: ParsedOptions) => {
  requirePositionals(parsed.positionals, 0);
  const projectId = required(parsed.options, "--project");
  return withCommandId(parsed, {
    kind: "create",
    projectId,
    spec: readSpec(parsed.options),
  });
};

const targetOf = (parsed: ParsedOptions) => {
  requirePositionals(parsed.positionals, 1);
  return {
    agentId: parsed.positionals[0] ?? "",
    expectedRevision: readExpectedRevision(
      parsed.options.get("--expected-revision"),
    ),
  };
};

/** `agents revise`: the new spec for one Agent at its expected revision. */
export const readReviseChange = (parsed: ParsedOptions) => {
  const target = targetOf(parsed);
  return withCommandId(parsed, {
    ...target,
    kind: "revise",
    spec: readSpec(parsed.options),
  });
};

/** `agents disable`: one Agent at its expected revision. */
export const readDisableChange = (parsed: ParsedOptions) =>
  withCommandId(parsed, { ...targetOf(parsed), kind: "disable" });
