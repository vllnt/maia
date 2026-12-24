import type {
  AgentRecord,
  AgentsChangeConfirmResult,
  AgentsChangePreviewResult,
  AgentsDetectResult,
  AgentsListResult,
  AgentSpec,
  AgentsShowResult,
} from "@maiaos/sdk";

import {
  cell,
  formatRows,
  tab,
  withNextPage,
} from "../../command-line/emit/index.js";

export type AgentsResult =
  | AgentsChangeConfirmResult
  | AgentsChangePreviewResult
  | AgentsDetectResult
  | AgentsListResult
  | AgentsShowResult;

/** JSON output is the lossless SDK result; text is one line per Agent. */
export type CliAgentsResult = {
  readonly command: AgentsResult["method"];
  readonly result: AgentsResult;
};

const labelled = (label: string, value: string | undefined): string[] =>
  value === undefined || value === "" ? [] : [`${label}=${value}`];

const headline = (agent: AgentRecord): string =>
  tab([
    agent.id,
    agent.state,
    agent.revision,
    agent.spec.harness,
    cell(agent.spec.name),
  ]);

const routeCells = (spec: AgentSpec): string[] => [
  ...labelled("connection", spec.connectionId),
  ...labelled("model", spec.model),
  ...labelled("effort", spec.effort),
];

/** The spec's fields, then its instruction with control characters blanked. */
const specLines = (spec: AgentSpec): string =>
  `${tab([
    ...routeCells(spec),
    `accountable=${spec.accountableActorId}`,
    ...labelled("manager", spec.managerAgentId),
    ...labelled("home", spec.homeSessionId),
    ...labelled("tools", spec.tools?.join(",")),
    ...labelled("mcp", spec.mcpServers?.join(",")),
    `placement=${spec.placement}`,
  ])}\n${spec.instruction.split("\n").map(cell).join("\n")}\n`;

const showLines = (agent: AgentRecord): string =>
  `${headline(agent)}\n${tab([`project=${agent.projectId}`, `digest=${agent.contentDigest}`, `updated=${agent.updatedAt}`])}\n${specLines(agent.spec)}`;

/** The Project and, for a creation or revision, the name and harness it proposes. */
const proposedLines = (result: AgentsChangePreviewResult): string => {
  const { change, current } = result;
  const project =
    change.kind === "create" ? change.projectId : current?.projectId;
  if (change.kind === "disable")
    return `${tab([`project=${project ?? ""}`])}\n`;
  const { harness, name } = change.spec;
  return `${tab([`project=${project ?? ""}`, `name=${cell(name)}`, `harness=${harness}`])}\n${specLines(change.spec)}`;
};

/** The change, its Agent and expiry, then the whole Agent it proposes and the one it replaces; the proof stays in `--json`. */
const previewLines = (result: AgentsChangePreviewResult): string =>
  `${tab([result.change.kind, result.agentId, `command=${result.commandId}`, `expires=${result.expiresAt}`])}\n${proposedLines(result)}${
    result.current === undefined ? "" : `current\t${headline(result.current)}\n`
  }`;

const detectLines = ({ harnesses, scopes }: AgentsDetectResult): string =>
  `${harnesses
    .map((harness) =>
      tab([
        harness.id,
        harness.found ? (harness.version ?? "version unknown") : "not found",
        ...harness.folders.map((folder) => `${folder.scope}:${folder.path}`),
      ]),
    )
    .join("\n")}\n${
    scopes.user.status === "unavailable"
      ? tab([
          "user",
          "unavailable",
          scopes.user.reason,
          ...("folder" in scopes.user && scopes.user.folder !== undefined
            ? [cell(scopes.user.folder)]
            : []),
        ])
      : tab(["user", "ok"])
  }\n`;

/** Human text never carries the preview proof; `--json` does, for confirmation. */
export const formatAgentsResult = ({ result }: CliAgentsResult): string => {
  switch (result.method) {
    case "agents.list":
      return withNextPage(
        formatRows(result.items, headline, {
          empty: "No Agents.",
          headers: ["AGENT", "STATE", "REVISION", "HARNESS", "NAME"],
        }),
        result.nextCursor,
      );
    case "agents.detect":
      return detectLines(result);
    case "agents.show":
      return showLines(result.agent);
    case "agents.change.preview":
      return previewLines(result);
    case "agents.change.confirm":
      return `${tab([result.agent.id, result.agent.state, result.agent.revision, result.receipt.receiptId, result.delivery])}\n`;
  }
};
