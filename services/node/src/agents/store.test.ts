import type { DatabaseSync } from "node:sqlite";

import {
  type AgentChange,
  type AgentsListParameters,
  type AgentSpec,
  agentSpecSchema,
  type SessionCreateParameters,
} from "@maiaos/protocol";
import { beforeEach, describe, expect, it } from "vitest";

import { NodeRuntimeError } from "../runtime/errors/index.js";
import { requireBindableConnection } from "../session/storage/executor/index.js";
import {
  createSession,
  listSessionActivations,
  startSession,
} from "../session/storage/index.js";
import {
  sessionCreateRequestDigest,
  sessionStartRequestDigest,
} from "../session/storage/record/index.js";
import { grantTestConnection } from "../testing/access/index.js";
import {
  makeSessionTestDatabase,
  seedSessionTestPrimaryCheckout,
  seedSessionTestProject,
  seedSessionTestWorkspace,
} from "../testing/database/index.js";

import type { AgentsStoreRequest as AgentsRequest } from "./contract.js";
import { executeAgentsStoreRequest } from "./store.js";

const actorId = "actor_local_user";
const projectId = "project_01";
let clock = 0;
let commands = 0;
/** One strictly increasing second per call keeps every write ordered. */
const tick = (): string =>
  new Date(
    Date.parse("2026-10-10T09:00:00.000Z") + ++clock * 1000,
  ).toISOString();
const nextCommand = (): string => `command_agent_${String(++commands)}`;
let entropy = 0;
/** A counter in the last four bytes makes every Agent ID and proof predictable and distinct. */
const sequentialBytes = (size: number): Uint8Array => {
  const bytes = new Uint8Array(size);
  new DataView(bytes.buffer).setUint32(size - 4, ++entropy);
  return bytes;
};

const nodeKey = (seed: number): Uint8Array => new Uint8Array(32).fill(seed);
let proofKey = nodeKey(7);
/** A restarted Node draws a new proof key and keeps the stored previews. */
const restartNode = (): void => {
  proofKey = nodeKey(9);
};

const runAs = (actor: string, database: DatabaseSync, request: AgentsRequest) =>
  executeAgentsStoreRequest(
    {
      actorId: actor,
      database,
      proofKey,
      randomBytes: sequentialBytes,
      sampleNow: tick,
    },
    request,
  );

const run = (database: DatabaseSync, request: AgentsRequest, now = tick()) =>
  executeAgentsStoreRequest(
    {
      actorId,
      database,
      proofKey,
      randomBytes: sequentialBytes,
      sampleNow: () => now,
    },
    request,
  );

const specOf = (overrides: Partial<AgentSpec> = {}): AgentSpec =>
  agentSpecSchema.parse({
    accountableActorId: actorId,
    harness: "claude-code",
    instruction: "Review pull requests and report only defects.",
    name: "Reviewer",
    placement: "local",
    ...overrides,
  });

const previewOf = (
  database: DatabaseSync,
  parameters: { readonly change: AgentChange; readonly commandId: string },
  now?: string,
) => {
  const result = run(
    database,
    { method: "agents.change.preview", parameters },
    now,
  );
  if (result.method !== "agents.change.preview") throw new Error("preview");
  return result;
};

const propose = (database: DatabaseSync, change: AgentChange, now?: string) =>
  previewOf(database, { change, commandId: nextCommand() }, now);

const confirmRequest = (preview: ReturnType<typeof propose>) =>
  ({
    method: "agents.change.confirm",
    parameters: {
      change: preview.change,
      commandId: preview.commandId,
      inputDigest: preview.inputDigest,
      proof: preview.proof,
    },
  }) as const;

const confirmed = (
  database: DatabaseSync,
  preview: ReturnType<typeof propose>,
  now?: string,
) => {
  const result = run(database, confirmRequest(preview), now);
  if (result.method !== "agents.change.confirm") throw new Error("confirm");
  return result;
};

const apply = (database: DatabaseSync, change: AgentChange) =>
  confirmed(database, propose(database, change));

const create = (database: DatabaseSync, spec = specOf()) =>
  apply(database, { kind: "create", projectId, spec });

const failure = (body: () => unknown): NodeRuntimeError => {
  try {
    body();
  } catch (error) {
    if (error instanceof NodeRuntimeError) return error;
    throw error;
  }
  throw new Error("Expected a failure.");
};

const list = (
  database: DatabaseSync,
  parameters: Partial<AgentsListParameters> = {},
) => {
  const result = run(database, {
    method: "agents.list",
    parameters: { limit: 100, projectId, ...parameters },
  });
  if (result.method !== "agents.list") throw new Error("list");
  return result;
};

const show = (database: DatabaseSync, agentId: string, revision?: string) => {
  const result = run(database, {
    method: "agents.show",
    parameters: { agentId, ...(revision === undefined ? {} : { revision }) },
  });
  if (result.method !== "agents.show") throw new Error("show");
  return result.agent;
};

const seedConnection = (
  database: DatabaseSync,
  id: string,
  options: {
    readonly executor?: "claude-code" | "codex-cli";
    readonly gateway?: boolean;
    readonly state?: string;
  } = {},
): void => {
  const at = "2026-10-01T00:00:00.000Z";
  database
    .prepare(
      `INSERT INTO connections(connection_id, name, executor, config_root_kind,
        config_root_path, state, max_concurrent_sessions, revision, created_at, updated_at)
       VALUES (?, ?, ?, 'maia-managed', ?, ?, 2, 1, ?, ?)`,
    )
    .run(
      id,
      id.replaceAll("_", "-"),
      // A gateway row keeps a placeholder executor; its marker row decides.
      options.executor ?? "codex-cli",
      `/private/${id}`,
      options.state ?? "enabled",
      at,
      at,
    );
  if (options.gateway === true)
    database
      .prepare(
        "INSERT INTO connection_gateways(connection_id, base_url, created_at) VALUES (?, 'https://gateway.example.com', ?)",
      )
      .run(id, at);
  grantTestConnection(database, id, { id: projectId, kind: "project" });
};

let database: DatabaseSync;
beforeEach(() => {
  database = makeSessionTestDatabase();
  proofKey = nodeKey(7);
});

describe("create, show and list", () => {
  it("creates revision 1 with a receipt on the agent aggregate", () => {
    const result = create(database);
    expect(result).toMatchObject({
      actorId,
      delivery: "new",
      kind: "create",
      method: "agents.change.confirm",
    });
    expect(result.agent).toMatchObject({
      projectId,
      revision: "1",
      state: "active",
    });
    expect(result.agent.id).toMatch(/^agent_[a-f0-9]{32}$/u);
    expect(result.receipt).toMatchObject({
      actorId,
      aggregateRevision: "1",
      method: "agents.change.confirm",
      target: { id: result.agent.id, type: "agent" },
    });
  });

  it("shows the current revision and any earlier one", () => {
    const created = create(database).agent;
    apply(database, {
      agentId: created.id,
      expectedRevision: "1",
      kind: "revise",
      spec: specOf({ instruction: "Report defects and risks." }),
    });
    expect(show(database, created.id).revision).toBe("2");
    expect(show(database, created.id, "1").spec.instruction).toBe(
      created.spec.instruction,
    );
    expect(failure(() => show(database, created.id, "9")).code).toBe(
      "resource_not_found",
    );
    expect(failure(() => show(database, `agent_${"0".repeat(32)}`)).code).toBe(
      "resource_not_found",
    );
  });

  it("lists the latest revision of each Agent of one Project in creation order", () => {
    seedSessionTestProject(database, "project_02");
    const first = create(database, specOf({ name: "First" })).agent;
    const second = create(database, specOf({ name: "Second" })).agent;
    apply(database, {
      kind: "create",
      projectId: "project_02",
      spec: specOf(),
    });
    apply(database, {
      agentId: first.id,
      expectedRevision: "1",
      kind: "revise",
      spec: specOf({ name: "First v2" }),
    });
    expect(
      list(database).items.map((item) => [
        item.id,
        item.revision,
        item.spec.name,
      ]),
    ).toEqual([
      [first.id, "2", "First v2"],
      [second.id, "1", "Second"],
    ]);
  });

  it("pages with a cursor and filters by state", () => {
    const agents = [1, 2, 3].map(
      (index) =>
        create(database, specOf({ name: `Agent ${String(index)}` })).agent,
    );
    apply(database, {
      agentId: agents[1]?.id ?? "",
      expectedRevision: "1",
      kind: "disable",
    });
    const firstPage = list(database, { limit: 2 });
    expect(firstPage.items).toHaveLength(2);
    const { nextCursor } = firstPage;
    expect(nextCursor).toBeDefined();
    expect(
      list(database, { afterCursor: nextCursor ?? "", limit: 2 }).items.map(
        (item) => item.id,
      ),
    ).toEqual([agents[2]?.id]);
    expect(
      list(database, { state: "disabled" }).items.map((item) => item.id),
    ).toEqual([agents[1]?.id]);
    expect(failure(() => list(database, { afterCursor: "nope" })).code).toBe(
      "storage_conflict",
    );
  });
});

describe("revise and disable", () => {
  it("advances the revision by one and keeps the digest of the content", () => {
    const created = create(database).agent;
    const revised = apply(database, {
      agentId: created.id,
      expectedRevision: "1",
      kind: "revise",
      spec: specOf({ instruction: "Report defects and risks." }),
    });
    expect(revised.agent.revision).toBe("2");
    expect(revised.agent.contentDigest).not.toBe(created.contentDigest);
    expect(revised.receipt.aggregateRevision).toBe("2");
    const unchanged = apply(database, {
      agentId: created.id,
      expectedRevision: "2",
      kind: "revise",
      spec: specOf({ instruction: "Report defects and risks." }),
    });
    expect(unchanged.agent.contentDigest).toBe(revised.agent.contentDigest);
  });

  it("disables, keeps the spec and refuses every later change", () => {
    const created = create(database).agent;
    const disabled = apply(database, {
      agentId: created.id,
      expectedRevision: "1",
      kind: "disable",
    });
    expect(disabled.agent).toMatchObject({ revision: "2", state: "disabled" });
    expect(disabled.agent.spec).toEqual(created.spec);
    expect(
      failure(() =>
        propose(database, {
          agentId: created.id,
          expectedRevision: "2",
          kind: "revise",
          spec: specOf(),
        }),
      ).code,
    ).toBe("storage_conflict");
  });

  it("refuses a preview from a stale revision", () => {
    const created = create(database).agent;
    apply(database, {
      agentId: created.id,
      expectedRevision: "1",
      kind: "disable",
    });
    expect(
      failure(() =>
        propose(database, {
          agentId: created.id,
          expectedRevision: "1",
          kind: "disable",
        }),
      ).code,
    ).toBe("storage_conflict");
  });

  it("lets only the first of two previews of one revision commit", () => {
    const created = create(database).agent;
    const change = (name: string): AgentChange => ({
      agentId: created.id,
      expectedRevision: "1",
      kind: "revise",
      spec: specOf({ name }),
    });
    const left = propose(database, change("Left"));
    const right = propose(database, change("Right"));
    expect(confirmed(database, left).agent.spec.name).toBe("Left");
    expect(failure(() => confirmed(database, right)).code).toBe(
      "storage_conflict",
    );
    expect(show(database, created.id).spec.name).toBe("Left");
    expect(
      database
        .prepare("SELECT 1 FROM command_receipts WHERE command_id = ?")
        .get(right.commandId),
    ).toBeUndefined();
  });
});

describe("confirmation proof", () => {
  it("replays an exact retry as a duplicate with the same receipt", () => {
    const preview = propose(database, {
      kind: "create",
      projectId,
      spec: specOf(),
    });
    const first = confirmed(database, preview);
    const again = confirmed(database, preview, "2026-10-10T10:00:00.000Z");
    expect(again.delivery).toBe("duplicate");
    expect(again.receipt).toEqual(first.receipt);
    expect(again.agent).toEqual(first.agent);
    expect(list(database).items).toHaveLength(1);
  });

  it("refuses an unknown, reused or expired proof", () => {
    const preview = propose(database, {
      kind: "create",
      projectId,
      spec: specOf(),
    });
    const forged = { ...confirmRequest(preview) };
    const tampered = {
      ...forged,
      parameters: { ...forged.parameters, proof: "A".repeat(43) },
    } as const;
    expect(failure(() => run(database, tampered)).code).toBe(
      "storage_conflict",
    );
    const late = propose(database, {
      kind: "create",
      projectId,
      spec: specOf(),
    });
    expect(
      failure(() => confirmed(database, late, "2026-10-10T12:00:00.000Z")).code,
    ).toBe("storage_conflict");
    expect(list(database).items).toHaveLength(0);
  });

  it("refuses a confirmation whose change differs from the previewed one", () => {
    const preview = propose(database, {
      kind: "create",
      projectId,
      spec: specOf(),
    });
    const request = confirmRequest(preview);
    const swapped = {
      ...request,
      parameters: {
        ...request.parameters,
        change: { kind: "create", projectId, spec: specOf({ name: "Other" }) },
      },
    } as const;
    expect(failure(() => run(database, swapped)).code).toBe("storage_conflict");
    expect(list(database).items).toHaveLength(0);
  });

  it("binds a proof to its actor and command", () => {
    const preview = propose(database, {
      kind: "create",
      projectId,
      spec: specOf(),
    });
    const request = confirmRequest(preview);
    expect(failure(() => runAs("actor_other", database, request)).code).toBe(
      "storage_conflict",
    );
    const renamed = {
      ...request,
      parameters: { ...request.parameters, commandId: "command_agent_other" },
    } as const;
    expect(failure(() => run(database, renamed)).code).toBe("storage_conflict");
    expect(list(database).items).toHaveLength(0);
  });
});

const openPreviews = () =>
  database.prepare("SELECT count(*) AS value FROM agent_previews").get();

const creating = (name = "Reviewer"): AgentChange => ({
  kind: "create",
  projectId,
  spec: specOf({ name }),
});

describe("preview identity", () => {
  const commandId = "command_agent_repeat";

  it("answers a repeated preview with the same reply: Agent, digest, proof and expiry", () => {
    const first = previewOf(database, { change: creating(), commandId });
    const again = previewOf(database, { change: creating(), commandId });
    expect(again).toEqual(first);
    expect(openPreviews()).toEqual({ value: 1 });
  });

  it("keeps the first reply confirmable after a retry was answered, and replays it for the second", () => {
    const first = previewOf(database, { change: creating(), commandId });
    const again = previewOf(database, { change: creating(), commandId });
    const result = confirmed(database, first);
    expect(result.agent.id).toBe(first.agentId);
    const replay = confirmed(database, again);
    expect(replay).toMatchObject({
      agent: result.agent,
      delivery: "duplicate",
    });
    expect(list(database).items).toHaveLength(1);
  });

  it("keeps the first reply confirmable after a Node restart until a retry follows", () => {
    const first = previewOf(database, { change: creating(), commandId });
    restartNode();
    expect(confirmed(database, first).agent.id).toBe(first.agentId);
  });

  it("answers a retry after a Node restart with a proof of the new key and retires the first", () => {
    const first = previewOf(database, { change: creating(), commandId });
    restartNode();
    const again = previewOf(database, { change: creating(), commandId });
    expect(again).toMatchObject({
      agentId: first.agentId,
      expiresAt: first.expiresAt,
    });
    expect(again.proof).not.toBe(first.proof);
    expect(openPreviews()).toEqual({ value: 1 });
    expect(failure(() => confirmed(database, first)).code).toBe(
      "storage_conflict",
    );
    expect(confirmed(database, again).agent.id).toBe(first.agentId);
  });

  it("refuses the same command ID for a different change and keeps the first preview", () => {
    const first = previewOf(database, { change: creating(), commandId });
    expect(
      failure(() =>
        previewOf(database, { change: creating("Other"), commandId }),
      ).code,
    ).toBe("storage_conflict");
    expect(openPreviews()).toEqual({ value: 1 });
    expect(confirmed(database, first).agent.spec.name).toBe("Reviewer");
  });

  it("starts a new identity once the earlier preview expired", () => {
    const first = previewOf(
      database,
      { change: creating(), commandId },
      "2026-10-10T09:00:00.000Z",
    );
    const later = previewOf(
      database,
      { change: creating(), commandId },
      "2026-10-10T09:01:00.000Z",
    );
    expect(later.agentId).not.toBe(first.agentId);
    expect(openPreviews()).toEqual({ value: 1 });
  });

  it("spends no preview capacity on retries", () => {
    const sameInstant = "2026-10-10T09:00:00.000Z";
    const repeats = Array.from({ length: 300 }, () =>
      previewOf(database, { change: creating(), commandId }, sameInstant),
    );
    expect(new Set(repeats.map((preview) => preview.agentId)).size).toBe(1);
    expect(openPreviews()).toEqual({ value: 1 });
  });
});

describe("references", () => {
  it("refuses a Project that does not exist", () => {
    expect(
      failure(() =>
        propose(database, {
          kind: "create",
          projectId: "project_missing",
          spec: specOf(),
        }),
      ).code,
    ).toBe("resource_not_found");
  });

  it("names no accountable actor but the authenticated one", () => {
    const stranger = specOf({ accountableActorId: "actor_someone_else" });
    expect(
      failure(() =>
        propose(database, { kind: "create", projectId, spec: stranger }),
      ).code,
    ).toBe("configuration_invalid");
    const agent = create(database).agent;
    expect(
      failure(() =>
        propose(database, {
          agentId: agent.id,
          expectedRevision: "1",
          kind: "revise",
          spec: stranger,
        }),
      ).code,
    ).toBe("configuration_invalid");
  });

  it("checks the Connection of the Agent", () => {
    seedConnection(database, "connection_vendor", { executor: "claude-code" });
    seedConnection(database, "connection_gateway", { gateway: true });
    seedConnection(database, "connection_off", { state: "disabled" });
    const refusal = (spec: AgentSpec) =>
      failure(() => propose(database, { kind: "create", projectId, spec }));
    expect(refusal(specOf({ connectionId: "connection_missing" })).code).toBe(
      "resource_not_found",
    );
    expect(refusal(specOf({ connectionId: "connection_off" }))).toMatchObject({
      code: "configuration_invalid",
      message:
        "The executor connection is disabled. Enable the connection or choose another one.",
      retryable: false,
    });
    expect(
      refusal(
        specOf({ connectionId: "connection_vendor", harness: "codex-cli" }),
      ).code,
    ).toBe("configuration_invalid");
    expect(
      refusal(specOf({ connectionId: "connection_vendor", harness: "pi" }))
        .code,
    ).toBe("configuration_invalid");
    expect(
      create(
        database,
        specOf({
          connectionId: "connection_gateway",
          harness: "codex-cli",
          model: "gpt-5.5",
        }),
      ).agent.spec.model,
    ).toBe("gpt-5.5");
    expect(
      create(
        database,
        specOf({
          connectionId: "connection_vendor",
          model: "model-large-1",
          name: "Model reviewer",
        }),
      ).agent.spec.model,
    ).toBe("model-large-1");
  });

  it.each([
    { connectionId: "connection_off", executor: "claude-code" },
    { connectionId: "connection_vendor", executor: "codex-cli" },
    { connectionId: "connection_vendor", executor: "codex-cli", model: "m" },
  ] as const)(
    "refuses the Connection $connectionId as Session creation does",
    (route) => {
      seedConnection(database, "connection_vendor", {
        executor: "claude-code",
      });
      seedConnection(database, "connection_off", { state: "disabled" });
      const viaSession = failure(() =>
        requireBindableConnection(database, route),
      );
      const viaAgent = failure(() =>
        propose(database, {
          kind: "create",
          projectId,
          spec: specOf({
            connectionId: route.connectionId,
            harness: route.executor,
            ...("model" in route ? { model: route.model } : {}),
          }),
        }),
      );
      expect(viaAgent).toMatchObject({
        code: viaSession.code,
        message: viaSession.message,
      });
    },
  );

  it("requires a manager of the same Project that is active and creates no cycle", () => {
    seedSessionTestProject(database, "project_02");
    const manager = create(database, specOf({ name: "Manager" })).agent;
    const elsewhere = apply(database, {
      kind: "create",
      projectId: "project_02",
      spec: specOf(),
    }).agent;
    const report = create(
      database,
      specOf({ managerAgentId: manager.id, name: "Report" }),
    ).agent;
    const refusal = (spec: AgentSpec) =>
      failure(() => propose(database, { kind: "create", projectId, spec }));
    expect(refusal(specOf({ managerAgentId: elsewhere.id })).code).toBe(
      "configuration_invalid",
    );
    expect(
      refusal(specOf({ managerAgentId: `agent_${"1".repeat(32)}` })).code,
    ).toBe("resource_not_found");
    const cycle = (agentId: string, managerAgentId: string) =>
      failure(() =>
        propose(database, {
          agentId,
          expectedRevision: "1",
          kind: "revise",
          spec: specOf({ managerAgentId }),
        }),
      );
    expect(cycle(manager.id, report.id).code).toBe("configuration_invalid");
    expect(cycle(manager.id, manager.id).code).toBe("configuration_invalid");
    apply(database, {
      agentId: manager.id,
      expectedRevision: "1",
      kind: "disable",
    });
    expect(refusal(specOf({ managerAgentId: manager.id })).code).toBe(
      "storage_conflict",
    );
  });

  it("requires a home Session of the same Project", () => {
    seedSessionTestWorkspace(database, {
      projectId: "project_02",
      revision: 1n,
      workspaceId: "workspace_02",
    });
    const sessionIn = (workspaceId: string, commandId: string): string => {
      const parameters = {
        commandId,
        expectedRevision: "0",
        workspaceId,
      } as const;
      return createSession(
        database,
        {
          actorId,
          parameters,
          requestDigest: sessionCreateRequestDigest(parameters),
        },
        tick(),
      ).session.id;
    };
    const home = sessionIn("workspace_01", "command_home_1");
    const foreign = sessionIn("workspace_02", "command_home_2");
    const refusal = (homeSessionId: string) =>
      failure(() =>
        propose(database, {
          kind: "create",
          projectId,
          spec: specOf({ homeSessionId }),
        }),
      );
    expect(refusal(foreign).code).toBe("configuration_invalid");
    expect(refusal("session_missing").code).toBe("resource_not_found");
    expect(
      create(database, specOf({ homeSessionId: home })).agent.spec
        .homeSessionId,
    ).toBe(home);
  });
});

const startFrom = (
  agentId: string,
  overrides: Partial<SessionCreateParameters> = {},
) => {
  const parameters: SessionCreateParameters = {
    agentId,
    commandId: nextCommand(),
    expectedRevision: "0",
    workspaceId: "workspace_01",
    ...overrides,
  };
  return createSession(
    database,
    {
      actorId,
      parameters,
      requestDigest: sessionCreateRequestDigest(parameters),
    },
    tick(),
  );
};
const startRefusal = (agentId: string, workspaceId = "workspace_01") =>
  failure(() => startFrom(agentId, { workspaceId })).code;
const bound = (sessionId: string) =>
  database
    .prepare(
      `SELECT agent_id AS agentId, CAST(agent_revision AS TEXT) AS revision
       FROM session_agents WHERE session_id = ?`,
    )
    .get(sessionId);
const sessionCount = () =>
  database.prepare("SELECT count(*) AS value FROM sessions").get();

describe("Sessions started from an Agent", () => {
  it("binds the Agent's Connection, effort and revision", () => {
    seedConnection(database, "connection_claude", { executor: "claude-code" });
    const agent = create(
      database,
      specOf({ connectionId: "connection_claude", effort: "high" }),
    ).agent;
    const { session } = startFrom(agent.id);
    expect(session.executor).toEqual({
      connectionId: "connection_claude",
      effort: "high",
      kind: "claude-code",
    });
    expect(bound(session.id)).toEqual({ agentId: agent.id, revision: "1" });
    expect(
      database
        .prepare(
          "SELECT payload_json AS payload FROM domain_events WHERE aggregate_id = ?",
        )
        .get(session.id),
    ).toMatchObject({
      payload: expect.stringContaining(`"agentId":"${agent.id}"`),
    });
  });

  it("binds a gateway Connection with the Agent's harness and model", () => {
    seedConnection(database, "connection_gateway", { gateway: true });
    const agent = create(
      database,
      specOf({
        connectionId: "connection_gateway",
        harness: "codex-cli",
        model: "gpt-5.5",
      }),
    ).agent;
    expect(startFrom(agent.id).session.executor).toEqual({
      connectionId: "connection_gateway",
      kind: "codex-cli",
      model: "gpt-5.5",
    });
  });

  it("lets the Node pick the account when the Agent names none", () => {
    seedConnection(database, "connection_codex", { executor: "codex-cli" });
    const agent = create(database, specOf({ harness: "codex-cli" })).agent;
    expect(startFrom(agent.id).session.executor).toEqual({
      connectionId: "connection_codex",
      kind: "codex-cli",
    });
  });

  it("refuses a disabled, unknown, foreign-Project or Maia-runtime Agent without a Session", () => {
    seedConnection(database, "connection_claude", { executor: "claude-code" });
    seedSessionTestWorkspace(database, {
      projectId: "project_02",
      revision: 1n,
      workspaceId: "workspace_02",
    });
    const agent = create(database).agent;
    const maia = create(database, specOf({ harness: "maia-agent" })).agent;
    const disabled = create(database).agent;
    apply(database, {
      agentId: disabled.id,
      expectedRevision: "1",
      kind: "disable",
    });
    expect(startRefusal(disabled.id)).toBe("storage_conflict");
    expect(startRefusal(`agent_${"0".repeat(32)}`)).toBe("resource_not_found");
    expect(startRefusal(agent.id, "workspace_02")).toBe(
      "configuration_invalid",
    );
    expect(startRefusal(maia.id)).toBe("configuration_invalid");
    expect(sessionCount()).toEqual({ value: 0 });
  });

  it("replays one command and keeps its Agent in the request digest", () => {
    seedConnection(database, "connection_claude", { executor: "claude-code" });
    const first = create(database).agent;
    const second = create(database, specOf({ name: "Planner" })).agent;
    const commandId = nextCommand();
    const created = startFrom(first.id, { commandId });
    expect(startFrom(first.id, { commandId })).toEqual({
      ...created,
      delivery: "duplicate",
    });
    expect(failure(() => startFrom(second.id, { commandId })).code).toBe(
      "storage_conflict",
    );
    expect(
      database.prepare("SELECT count(*) AS value FROM session_agents").get(),
    ).toEqual({ value: 1 });
  });

  it("starts with the instruction of the revision the Session was created from", () => {
    seedConnection(database, "connection_claude", { executor: "claude-code" });
    seedSessionTestPrimaryCheckout(database, {
      path: "/workspace/project",
      workspaceId: "workspace_01",
    });
    const agent = create(database).agent;
    const { session } = startFrom(agent.id);
    apply(database, {
      agentId: agent.id,
      expectedRevision: "1",
      kind: "revise",
      spec: specOf({ instruction: "Only summarize the change." }),
    });
    const parameters = {
      commandId: nextCommand(),
      expectedRevision: "1",
      sessionId: session.id,
    } as const;
    startSession(
      database,
      {
        actorId,
        parameters,
        requestDigest: sessionStartRequestDigest(parameters),
      },
      tick(),
    );
    expect(
      listSessionActivations(database, "queued", 10).map(
        (activation) => activation.executor?.instruction,
      ),
    ).toEqual(["Review pull requests and report only defects."]);
  });

  it("seeds an Agent memory Page atomically on create and emits project.page.changed", () => {
    const agent = create(database).agent;
    const expectedSlug = `agent-${agent.id.slice(6)}-memory`;
    const row = database
      .prepare(
        "SELECT page_id AS pageId, project_id AS projectId, slug, state FROM project_pages WHERE page_id = ?",
      )
      .get(agent.id);
    expect(row).toEqual({
      pageId: agent.id,
      projectId,
      slug: expectedSlug,
      state: "active",
    });
    const rev = database
      .prepare(
        "SELECT operation, actor_json AS actor, snapshot_json AS snapshot FROM project_page_revisions WHERE page_id = ? AND revision = 1",
      )
      .get(agent.id);
    expect(rev).toMatchObject({
      actor: '{"principal":{"id":"node","kind":"node"}}',
      operation: "project.page.create",
    });
    const event = database
      .prepare(
        "SELECT event_type AS kind, payload_json AS payload FROM domain_events WHERE aggregate_type = 'project_page' AND aggregate_id = ?",
      )
      .get(agent.id);
    expect(event).toMatchObject({
      kind: "project.page.changed",
      payload: expect.stringContaining(`"pageId":"${agent.id}"`),
    });
  });
});
