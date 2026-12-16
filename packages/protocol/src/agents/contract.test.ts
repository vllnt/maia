import { describe, expect, it } from "vitest";

import { COORDINATOR_TOOL_OPERATIONS } from "../coordinator-tool/index.js";
import { agentExposureOf } from "../feature/index.js";
import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
  receiptListParametersSchema,
} from "../local-node/index.js";
import { sessionCreateParametersSchema } from "../session/index.js";
import { SESSION_ROLE_OPERATIONS } from "../session-guard/index.js";

import {
  agentRecordSchema,
  agentsChangeConfirmParametersSchema,
  agentsChangeConfirmResultSchema,
  agentsChangePreviewParametersSchema,
  agentsChangePreviewResultSchema,
  agentsDetectParametersSchema,
  agentsDetectResultSchema,
  agentsListParametersSchema,
  agentsListResultSchema,
  agentSpecSchema,
  agentsShowParametersSchema,
  agentsShowResultSchema,
} from "./contract.js";

const at = "2026-10-01T00:00:00.000Z";
const later = "2026-10-01T00:05:00.000Z";
const agentId = `agent_${"a".repeat(32)}`;
const digest = `sha256:${"b".repeat(64)}`;
const spec = {
  accountableActorId: "actor_local_user",
  harness: "claude-code",
  instruction: "Review pull requests and report risks.",
  name: "Reviewer",
  placement: "local",
} as const;
const withConnection = {
  ...spec,
  connectionId: "connection_01",
  effort: "high",
  model: "claude-opus",
};
const agent = {
  contentDigest: digest,
  createdAt: at,
  id: agentId,
  projectId: "project_01",
  revision: "1",
  schemaVersion: "maia.agent/v1",
  spec,
  state: "active",
  updatedAt: at,
} as const;
const revised = {
  ...agent,
  revision: "2",
  spec: withConnection,
  updatedAt: later,
} as const;
const disabled = { ...revised, revision: "3", state: "disabled" } as const;
const create = { kind: "create", projectId: "project_01", spec } as const;
const revise = {
  agentId,
  expectedRevision: "1",
  kind: "revise",
  spec: withConnection,
} as const;
const disable = { agentId, expectedRevision: "2", kind: "disable" } as const;
const confirmation = { inputDigest: digest, proof: "p".repeat(43) };
const issued = {
  ...confirmation,
  actorId: "actor_local_user",
  agentId,
  expiresAt: "2026-10-01T00:00:30.000Z",
  issuedAt: at,
};
type Versioned = { readonly revision: string; readonly updatedAt: string };
const receiptFor = (commandId: string, value: Versioned) => ({
  actorId: issued.actorId,
  aggregateRevision: value.revision,
  commandId,
  createdAt: value.updatedAt,
  eventCursor: "7",
  method: "agents.change.confirm",
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: agentId, type: "agent" },
  updatedAt: value.updatedAt,
});
const confirmed = (
  commandId: string,
  value: typeof agent | typeof disabled | typeof revised,
  kind: "create" | "disable" | "revise" = "revise",
) => ({
  actorId: issued.actorId,
  agent: value,
  commandId,
  delivery: "new",
  inputDigest: digest,
  kind,
  method: "agents.change.confirm",
  receipt: receiptFor(commandId, value),
});

const cases = [
  [
    "agents.list",
    { limit: 100, projectId: "project_01", state: "active" },
    { items: [agent], method: "agents.list", nextCursor: "cursor_01" },
    agentsListParametersSchema,
    agentsListResultSchema,
  ],
  [
    "agents.show",
    { agentId, revision: "1" },
    { agent, method: "agents.show" },
    agentsShowParametersSchema,
    agentsShowResultSchema,
  ],
  [
    "agents.change.preview",
    { change: revise, commandId: "command_agent_01" },
    {
      ...issued,
      change: revise,
      commandId: "command_agent_01",
      current: agent,
      method: "agents.change.preview",
    },
    agentsChangePreviewParametersSchema,
    agentsChangePreviewResultSchema,
  ],
  [
    "agents.change.confirm",
    { change: revise, commandId: "command_agent_01", ...confirmation },
    confirmed("command_agent_01", revised),
    agentsChangeConfirmParametersSchema,
    agentsChangeConfirmResultSchema,
  ],
] as const;

describe("Agent definition contract", () => {
  it("registers strict operations; only the reads reach a coordinator", () => {
    cases.forEach(([method, parameters, result, input, output]) => {
      expect(input.parse(parameters)).toEqual(parameters);
      expect(output.parse(result)).toEqual(result);
      expect(
        localNodeRequestPayloadSchema.parse({ method, parameters }),
      ).toEqual({ method, parameters });
      expect(localNodeSuccessResultSchema.parse(result)).toEqual(result);
      expect(
        input.safeParse({ ...parameters, actorId: "forged" }).success,
      ).toBe(false);
      expect(output.safeParse({ ...result, authority: true }).success).toBe(
        false,
      );
      const read = method === "agents.list" || method === "agents.show";
      expect(agentExposureOf(method).access).toBe(
        read ? "unsupported" : "human-only",
      );
      expect(COORDINATOR_TOOL_OPERATIONS.includes(method as never)).toBe(read);
      expect(
        receiptListParametersSchema.safeParse({ limit: 1, method }).success,
      ).toBe(method === "agents.change.confirm");
    });
  });

  it("registers detection as a CLI-only read with no Skill names, binary paths or accounts", () => {
    const parameters = {};
    const result = {
      harnesses: [
        {
          folders: [{ path: "~/.claude/skills", scope: "user" }],
          found: true,
          id: "claude-code",
          version: "2.1.0",
        },
        { folders: [], found: false, id: "codex-cli" },
      ],
      method: "agents.detect",
      scopes: {
        user: { reason: "failed", status: "unavailable" },
      },
    } as const;
    expect(agentsDetectParametersSchema.parse(parameters)).toEqual(parameters);
    expect(agentsDetectResultSchema.parse(result)).toEqual(result);
    expect(
      localNodeRequestPayloadSchema.parse({
        method: "agents.detect",
        parameters,
      }),
    ).toEqual({ method: "agents.detect", parameters });
    expect(localNodeSuccessResultSchema.parse(result)).toEqual(result);
    expect(
      agentsDetectParametersSchema.safeParse({ projectId: "project_01" })
        .success,
    ).toBe(false);
    expect(
      agentsDetectResultSchema.safeParse({
        ...result,
        harnesses: [{ ...result.harnesses[0], binaryPath: "/usr/bin/claude" }],
      }).success,
    ).toBe(false);
    expect(
      agentsDetectResultSchema.safeParse({
        ...result,
        scopes: {
          ...result.scopes,
          user: { reason: "stderr text", status: "unavailable" },
        },
      }).success,
    ).toBe(false);
    const shared = {
      ...result,
      scopes: {
        user: {
          folder: "/var/tmp",
          reason: "read_denial_shared_ancestor",
          status: "unavailable",
        },
      },
    } as const;
    expect(agentsDetectResultSchema.parse(shared)).toEqual(shared);
    expect(localNodeSuccessResultSchema.parse(shared)).toEqual(shared);
    expect(
      agentsDetectResultSchema.safeParse({
        ...result,
        scopes: { user: { ...result.scopes.user, folder: "/var/tmp" } },
      }).success,
    ).toBe(false);
    expect(agentExposureOf("agents.detect").access).toBe("unsupported");
    expect(COORDINATOR_TOOL_OPERATIONS.includes("agents.detect" as never)).toBe(
      false,
    );
  });

  it("denies a Session credential every Agent operation", () => {
    Object.values(SESSION_ROLE_OPERATIONS).forEach((operations) => {
      expect(operations.some((name) => name.startsWith("agents."))).toBe(false);
    });
  });

  it("accepts the four harnesses and refuses ACP and remote placement", () => {
    ["claude-code", "codex-cli", "maia-agent", "pi"].forEach((harness) => {
      expect(agentSpecSchema.safeParse({ ...spec, harness }).success).toBe(
        true,
      );
    });
    [
      { harness: "acp" },
      { harness: "claude" },
      { placement: "remote" },
    ].forEach((patch) => {
      expect(agentSpecSchema.safeParse({ ...spec, ...patch }).success).toBe(
        false,
      );
    });
  });

  it("rejects an unsupported effort and a model without a Connection", () => {
    expect(agentSpecSchema.safeParse(withConnection).success).toBe(true);
    [
      { ...withConnection, effort: "ultra" },
      { ...withConnection, effort: "turbo" },
      { ...withConnection, harness: "pi" },
      { ...spec, model: "claude-opus" },
    ].forEach((value) => {
      expect(agentSpecSchema.safeParse(value).success).toBe(false);
    });
    expect(
      agentSpecSchema.safeParse({
        ...spec,
        effort: "ultra",
        harness: "codex-cli",
      }).success,
    ).toBe(true);
  });

  it("takes a tool selection and MCP servers, the servers for a vendor CLI alone", () => {
    const chosen = { ...spec, mcpServers: ["docs"], tools: ["board", "core"] };
    expect(agentSpecSchema.parse(chosen)).toEqual(chosen);
    expect(
      agentSpecSchema.safeParse({ ...chosen, harness: "codex-cli" }).success,
    ).toBe(true);
    expect(
      agentSpecSchema.safeParse({ ...spec, harness: "pi", tools: [] }).success,
    ).toBe(true);
    [
      { harness: "pi" },
      { harness: "maia-agent" },
      { mcpServers: ["docs", "docs"] },
      { mcpServers: ["maia_worker"] },
      { tools: ["board", "board"] },
      { tools: ["everything"] },
    ].forEach((patch) => {
      expect(agentSpecSchema.safeParse({ ...chosen, ...patch }).success).toBe(
        false,
      );
    });
  });

  it("refuses fallbacks and skillRefs, which nothing reads yet, in an otherwise valid old spec", () => {
    expect(
      agentSpecSchema.safeParse({ ...spec, fallbacks: [], skillRefs: [] })
        .success,
    ).toBe(false);
  });

  it("bounds the instruction and the name", () => {
    [
      { instruction: "" },
      { instruction: "x".repeat(16_385) },
      { name: " " },
      { placement: undefined },
    ].forEach((patch) => {
      expect(agentSpecSchema.safeParse({ ...spec, ...patch }).success).toBe(
        false,
      );
    });
  });

  it("ties state to revision and keeps disabled Agents as evidence", () => {
    expect(agentRecordSchema.parse(disabled)).toEqual(disabled);
    [
      { id: "agent_01" },
      { id: `agent_${"A".repeat(32)}` },
      { revision: "0" },
      { updatedAt: "2026-09-30T00:00:00.000Z" },
      { schemaVersion: "maia.agent/v2" },
      { state: "removed" },
      { state: "disabled" },
    ].forEach((patch) => {
      expect(agentRecordSchema.safeParse({ ...agent, ...patch }).success).toBe(
        false,
      );
    });
  });

  it("bounds a change to one exact Agent and the preview to forward time", () => {
    [create, revise, disable].forEach((change) => {
      expect(
        agentsChangePreviewParametersSchema.safeParse({
          change,
          commandId: "command_agent_01",
        }).success,
      ).toBe(true);
    });
    [
      { ...disable, agentId: "all" },
      { ...disable, expectedRevision: "0" },
      { ...disable, spec },
      { ...revise, spec: undefined },
      { ...create, agentId },
      { ...create, projectId: "*" },
      { agentId, expectedRevision: "1", kind: "enable" },
    ].forEach((change) => {
      expect(
        agentsChangePreviewParametersSchema.safeParse({
          change,
          commandId: "command_agent_01",
        }).success,
      ).toBe(false);
    });
    const preview = cases[2][2];
    [{ expiresAt: at }, { expiresAt: "2026-09-30T00:00:00.000Z" }].forEach(
      (patch) => {
        expect(
          agentsChangePreviewResultSchema.safeParse({ ...preview, ...patch })
            .success,
        ).toBe(false);
      },
    );
  });

  it("binds each confirmation to its receipt, revision and kind", () => {
    const base = cases[3][2];
    expect(
      localNodeSuccessResultSchema.safeParse({ ...base, delivery: "duplicate" })
        .success,
    ).toBe(true);
    [
      { actorId: "other" },
      { commandId: "other" },
      { method: "session.stop" },
      { aggregateRevision: "3" },
      { target: { id: agentId, type: "hold" } },
      { target: { id: `agent_${"c".repeat(32)}`, type: "agent" } },
      { createdAt: "2026-10-01T00:09:00.000Z" },
    ].forEach((patch) => {
      expect(
        agentsChangeConfirmResultSchema.safeParse({
          ...base,
          receipt: { ...base.receipt, ...patch },
        }).success,
      ).toBe(false);
    });
    expect(
      agentsChangeConfirmResultSchema.safeParse({
        ...base,
        proof: confirmation.proof,
      }).success,
    ).toBe(false);
    const ok = (...input: Parameters<typeof confirmed>) =>
      agentsChangeConfirmResultSchema.safeParse(confirmed(...input)).success;
    expect(ok("command_agent_01", agent, "create")).toBe(true);
    expect(ok("command_agent_01", disabled, "disable")).toBe(true);
    expect(ok("command_agent_01", revised, "create")).toBe(false);
    expect(ok("command_agent_01", disabled, "revise")).toBe(false);
    expect(ok("command_agent_01", revised, "disable")).toBe(false);
  });
});

describe("Session creation from an Agent", () => {
  const session = {
    agentId,
    commandId: "command_session_01",
    expectedRevision: "0",
    workspaceId: "workspace_01",
  };

  it("takes the Agent alone, with a title or role", () => {
    expect(sessionCreateParametersSchema.parse(session)).toEqual(session);
    expect(
      sessionCreateParametersSchema.safeParse({
        ...session,
        role: "orchestrator",
        title: "Review",
      }).success,
    ).toBe(true);
  });

  it("takes a tool selection and MCP servers that override the Agent's", () => {
    const chosen = { ...session, mcpServers: ["docs"], tools: [] };
    expect(sessionCreateParametersSchema.parse(chosen)).toEqual(chosen);
    [
      {
        mcpServers: Array.from(
          { length: 9 },
          (_, index) => `s${String(index)}`,
        ),
      },
      { mcpServers: ["maiadocs"] },
      { tools: ["core", "core"] },
    ].forEach((patch) => {
      expect(
        sessionCreateParametersSchema.safeParse({ ...session, ...patch })
          .success,
      ).toBe(false);
    });
  });

  it("refuses an Agent beside any other selection", () => {
    [
      { connectionId: "connection_01" },
      { executor: "claude-code" },
      { effort: "high" },
      { model: "claude-opus" },
      {
        definitionRef: { contentDigest: digest, key: "builtin", version: "1" },
      },
      { agentId: "all" },
    ].forEach((patch) => {
      expect(
        sessionCreateParametersSchema.safeParse({ ...session, ...patch })
          .success,
      ).toBe(false);
    });
  });
});
