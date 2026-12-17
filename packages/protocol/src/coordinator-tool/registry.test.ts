import * as JsonSchema from "effect/JsonSchema";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";

import { MAIA_FEATURE_OPERATIONS } from "../feature/index.js";
import { LOCAL_NODE_REQUEST_METHODS } from "../local-node/index.js";
import { withoutNullBranches } from "../runtime-schema/effect-schema.js";
import { DEFAULT_SESSION_LIST_PAGE_SIZE } from "../session/index.js";
import { SESSION_ROLE_OPERATIONS } from "../session-guard/index.js";

import { requestParametersEffectSchemas } from "./input-schema.js";
import {
  botToolDefinitions,
  COORDINATOR_TOOL_OPERATIONS,
  coordinatorToolDefinitions,
  coordinatorToolName,
  operationParametersJsonSchemas,
  workerToolDefinitions,
} from "./registry.js";

const riskOf = (operation: string): string | undefined =>
  MAIA_FEATURE_OPERATIONS.find(({ method }) => method === operation)?.policy
    .risk;

const exposure = (operation: string): string | undefined =>
  MAIA_FEATURE_OPERATIONS.find(({ method }) => method === operation)
    ?.projections.agent.access;

/**
 * The reviewed coordinator allowlist with each tool's readOnly and destructive
 * hints. Adding or removing a row changes what the coordinator principal may
 * call: a reviewed authority change.
 */
const REVIEWED_COORDINATOR_TOOLS = [
  ["agents.list", true, false],
  ["agents.show", true, false],
  ["approval.list", true, false],
  ["approval.respond", false, true],
  ["approval.show", true, false],
  ["browser.act", false, false],
  ["browser.close", false, false],
  ["browser.navigate", false, false],
  ["browser.open", false, false],
  ["browser.preview.start", false, false],
  ["browser.preview.stop", false, false],
  ["browser.screenshot", false, false],
  ["browser.snapshot", true, false],
  ["connection.detect", true, false],
  ["connection.list", true, false],
  ["connection.models.list", true, false],
  ["connection.show", true, false],
  ["connection.usage.show", true, false],
  ["container.index.list", true, false],
  ["discovery.sessions.list", true, false],
  ["node.status", true, false],
  ["node.update.pause", false, false],
  ["node.update.resume", false, false],
  ["node.update.show", true, false],
  ["port.lease.acquire", false, false],
  ["port.lease.list", true, false],
  ["port.lease.release", false, false],
  ["port.lease.renew", false, false],
  ["project.guard.show", true, false],
  ["project.list", true, false],
  ["project.show", true, false],
  ["receipt.get", true, false],
  ["reference.resolve", true, false],
  ["routine.list", true, false],
  ["routine.runs", true, false],
  ["routine.show", true, false],
  ["run.ledger.create", false, false],
  ["run.ledger.list", true, false],
  ["run.ledger.task.dispatch", false, false],
  ["run.ledger.task.list", true, false],
  ["run.ledger.task.settle", false, false],
  ["run.ledger.task.show", true, false],
  ["session.archive", false, true],
  ["session.background.list", true, false],
  ["session.checkpoint.list", true, false],
  ["session.command.list", true, false],
  ["session.command.send", false, false],
  ["session.create", false, false],
  ["session.diff", true, false],
  ["session.events.list", true, false],
  ["session.git.status", true, false],
  ["session.history.read", true, false],
  ["session.list", true, false],
  ["session.observe", true, false],
  ["session.rename", false, false],
  ["session.resume", false, false],
  ["session.search", true, false],
  ["session.settings.set", false, false],
  ["session.show", true, false],
  ["session.start", false, false],
  ["session.stop", false, true],
  ["turn.cancel", false, true],
  ["turn.interrupt", false, true],
  ["turn.queue.list", true, false],
  ["turn.queue.promote", false, true],
  ["turn.send", false, false],
  ["turn.show", true, false],
  ["turn.wait", true, false],
  ["workspace.branches.list", true, false],
  ["workspace.code-host.show", true, false],
  ["workspace.list", true, false],
  ["workspace.show", true, false],
] as const;

describe("coordinator tool registry", () => {
  it("derives exactly the reviewed allowlist and hints from the descriptors", () => {
    const tools = coordinatorToolDefinitions();
    expect(
      tools
        .map(({ destructive, operation, readOnly }) => [
          operation,
          readOnly,
          destructive,
        ])
        .toSorted(([left], [right]) =>
          String(left).localeCompare(String(right)),
        ),
    ).toEqual(REVIEWED_COORDINATOR_TOOLS);
    expect(tools.map(({ operation }) => operation)).toEqual(
      COORDINATOR_TOOL_OPERATIONS,
    );
    expect(
      MAIA_FEATURE_OPERATIONS.flatMap(({ method, projections }) =>
        projections.coordinator === false
          ? []
          : [[method, projections.coordinator.description]],
      ),
    ).toEqual(
      tools.map(({ description, operation }) => [operation, description]),
    );
    expect(COORDINATOR_TOOL_OPERATIONS).toEqual(
      expect.arrayContaining([
        "approval.list",
        "approval.respond",
        "approval.show",
      ]),
    );
  });

  it("reads a parameter schema for every request method", () => {
    const parameters = requestParametersEffectSchemas();
    expect([...parameters.keys()].toSorted()).toEqual(
      [...LOCAL_NODE_REQUEST_METHODS].toSorted(),
    );
  });

  it("keeps the operator-only worktree path option out of MCP tool inputs", () => {
    [
      coordinatorToolDefinitions(),
      workerToolDefinitions("orchestrator"),
    ].forEach((tools) => {
      const show = tools.find(({ operation }) => operation === "session.show");
      expect(show?.inputSchema.properties).toEqual({
        sessionId: expect.objectContaining({ type: "string" }),
      });
      expect(show?.inputSchema.required).toEqual(["sessionId"]);
    });
    expect(
      operationParametersJsonSchemas()["session.show"]?.properties,
    ).toHaveProperty("includeWorktreePath");
    expect(
      operationParametersJsonSchemas()["session.show"]?.properties,
    ).toHaveProperty("includeContextBreakdown");
  });

  it("offers optional host health to the coordinator and Session tools", () => {
    const definitions = [
      coordinatorToolDefinitions(),
      workerToolDefinitions(),
      workerToolDefinitions("orchestrator"),
    ];
    definitions.forEach((tools) => {
      const status = tools.find(({ operation }) => operation === "node.status");
      expect(status).toMatchObject({
        inputSchema: { properties: { hostHealth: expect.any(Object) } },
        readOnly: true,
      });
      expect(status?.inputSchema.required ?? []).not.toContain("hostHealth");
    });
  });

  it("exposes the coordinator loop and, among human-only methods, only turn.send and the grant-gated approval.respond", () => {
    expect(COORDINATOR_TOOL_OPERATIONS).toContain("turn.wait");
    expect(
      COORDINATOR_TOOL_OPERATIONS.filter(
        (operation) => exposure(operation) === "human-only",
      ),
    ).toEqual(["turn.send", "approval.respond"]);
    expect(COORDINATOR_TOOL_OPERATIONS).not.toContain("connection.create");
    expect(COORDINATOR_TOOL_OPERATIONS).not.toContain("interaction.respond");
  });

  it("names tools uniquely within the MCP name alphabet", () => {
    const names = coordinatorToolDefinitions().map((tool) => tool.name);
    expect(new Set(names).size).toBe(names.length);
    names.forEach((name) => {
      expect(name).toMatch(/^[a-z_]{1,64}$/u);
    });
    expect(coordinatorToolName("session.events.list")).toBe(
      "session_events_list",
    );
  });

  it("generates object input schemas that never offer null", () => {
    const tools = coordinatorToolDefinitions();
    tools.forEach((tool) => {
      expect(tool.inputSchema.type).toBe("object");
      expect(JSON.stringify(tool.inputSchema)).not.toContain('"null"');
    });
    const createParameters =
      requestParametersEffectSchemas().get("session.create");
    if (createParameters === undefined) throw new Error("No session.create.");
    const raw = JsonSchema.toDocumentDraft07(
      Schema.toJsonSchemaDocument(createParameters, {
        onExcessProperty: "error",
      }),
    );
    expect(JSON.stringify(raw)).toContain('"null"');
    const create = tools.find((tool) => tool.operation === "session.create");
    expect(create?.inputSchema.required).toContain("commandId");
    expect(create?.readOnly).toBe(false);
    const stop = tools.find((tool) => tool.operation === "session.stop");
    expect(stop?.destructive).toBe(true);
  });

  it("lets every list read its first page without a cursor", () => {
    const tools = coordinatorToolDefinitions();
    [
      "connection.list",
      "project.list",
      "session.list",
      "workspace.list",
    ].forEach((operation) => {
      const tool = tools.find((item) => item.operation === operation);
      expect(tool?.inputSchema.required ?? []).not.toContain("afterCursor");
      expect(tool?.description).toContain("First page: omit afterCursor");
    });
  });

  it("offers coding Session review as a read and archive as a destructive tool", () => {
    const tools = coordinatorToolDefinitions();
    const diff = tools.find((tool) => tool.operation === "session.diff");
    const archive = tools.find((tool) => tool.operation === "session.archive");
    expect([diff?.readOnly, diff?.destructive]).toEqual([true, false]);
    expect([archive?.readOnly, archive?.destructive]).toEqual([false, true]);
    expect(archive?.inputSchema.required).toEqual(
      expect.arrayContaining(["commandId", "expectedRevision", "sessionId"]),
    );
    const create = tools.find((tool) => tool.operation === "session.create");
    expect(JSON.stringify(create?.inputSchema)).toContain('"baseRef"');
  });

  it("drops null branches and keeps the remaining alternatives", () => {
    expect(
      withoutNullBranches({
        anyOf: [{ type: "string" }, { type: "null" }],
        description: "Cursor.",
      }),
    ).toEqual({ description: "Cursor.", type: "string" });
    expect(
      withoutNullBranches({
        properties: {
          mode: {
            anyOf: [{ type: "string" }, { type: "number" }, { type: "null" }],
          },
        },
      }),
    ).toEqual({
      properties: { mode: { anyOf: [{ type: "string" }, { type: "number" }] } },
    });
  });
});

/** The Node SDK operation a descriptor binds, or `undefined` for a method with none. */
const boundSdkOperation = (operation: string): string | undefined => {
  const sdk = MAIA_FEATURE_OPERATIONS.find(
    ({ method }) => method === operation,
  )?.sdk;
  return sdk === undefined || sdk === false || sdk.client !== "local-node"
    ? undefined
    : sdk.operation;
};

describe("MCP tools generated from the registry", () => {
  it("makes a tool for every operation the registry exposes to MCP, and for no other", () => {
    const exposed: readonly string[] = MAIA_FEATURE_OPERATIONS.filter(
      ({ projections }) => projections.coordinator !== false,
    ).map(({ method }) => method);
    const tools: readonly string[] = coordinatorToolDefinitions().map(
      ({ operation }) => operation,
    );
    expect({
      missingTool: exposed.filter((operation) => !tools.includes(operation)),
      toolWithoutExposure: tools.filter(
        (operation) => !exposed.includes(operation),
      ),
    }).toEqual({ missingTool: [], toolWithoutExposure: [] });
    expect(COORDINATOR_TOOL_OPERATIONS).toEqual(exposed);
  });

  it("binds every tool, coordinator and Session role, to the SDK operation of its descriptor", () => {
    const tools = [
      ...coordinatorToolDefinitions(),
      ...workerToolDefinitions("orchestrator"),
    ];
    expect(
      tools
        .filter(
          ({ operation, sdkOperation }) =>
            boundSdkOperation(operation) !== sdkOperation,
        )
        .map(({ operation }) => operation),
    ).toEqual([]);
    expect(
      Object.values(SESSION_ROLE_OPERATIONS)
        .flat()
        .filter((operation) => boundSdkOperation(operation) === undefined),
    ).toEqual([]);
  });
});

describe("worker MCP projection", () => {
  it("advertises exactly the worker role, with strict generated schemas", () => {
    const tools = workerToolDefinitions();
    expect(tools.map(({ operation }) => operation)).toEqual(
      SESSION_ROLE_OPERATIONS.worker,
    );
    expect(tools.map(({ name }) => name)).not.toContain("session_create");
    expect(tools.map(({ name }) => name)).not.toContain("approval_respond");
    const sessionList = tools.find(({ name }) => name === "session_list");
    expect(sessionList).toMatchObject({
      description: expect.stringContaining("this worker's Project only"),
      operation: "session.list",
      readOnly: true,
    });
    // A worker may list its Project's Sessions with no arguments at all.
    expect(sessionList?.inputSchema.required ?? []).toEqual([]);
    expect(sessionList?.description).toContain(
      `limit defaults to ${String(DEFAULT_SESSION_LIST_PAGE_SIZE)}`,
    );
    tools.forEach((tool) => {
      expect(tool.inputSchema.type).toBe("object");
      expect(tool.inputSchema.additionalProperties).toBe(false);
    });
    expect(
      tools.find(({ name }) => name === "context_show")?.inputSchema,
    ).toEqual({ additionalProperties: false, type: "object" });
  });

  it("advertises an orchestrator its children's tools, each limited to its own children", () => {
    const tools = workerToolDefinitions("orchestrator");
    expect(tools.map(({ operation }) => operation)).toEqual(
      SESSION_ROLE_OPERATIONS.orchestrator,
    );
    const names = tools.map(({ name }) => name);
    expect(names).toEqual(
      expect.arrayContaining([
        "session_create",
        "session_show",
        "session_start",
        "session_stop",
        "turn_send",
        "turn_show",
      ]),
    );
    expect(names).not.toContain("session_archive");
    expect(names).toEqual(
      expect.arrayContaining([
        "approval_list",
        "approval_respond",
        "approval_show",
      ]),
    );
    [
      "approval_list",
      "approval_respond",
      "approval_show",
      "session_show",
      "session_start",
      "session_stop",
      "turn_send",
      "turn_show",
    ].forEach((name) => {
      expect(tools.find((tool) => tool.name === name)?.description).toContain(
        "your own child Sessions only",
      );
    });
    expect(workerToolDefinitions().map(({ name }) => name)).not.toContain(
      "turn_send",
    );
    tools.forEach((tool) => {
      expect(tool.inputSchema.additionalProperties).toBe(false);
    });
  });

  it("gives every Session fork and switch as proposals a person confirms, never their confirm", () => {
    const tools = workerToolDefinitions();
    ["session_fork_preview", "session_switch_preview"].forEach((name) => {
      const tool = tools.find((candidate) => candidate.name === name);
      expect(tool?.description).toContain(
        "A person confirms it from their inbox",
      );
      expect(tool?.readOnly).toBe(false);
    });
    expect(tools.map(({ name }) => name)).not.toEqual(
      expect.arrayContaining(["session_fork_confirm"]),
    );
    expect(
      workerToolDefinitions("orchestrator").map(({ name }) => name),
    ).not.toEqual(expect.arrayContaining(["session_switch_confirm"]));
  });

  it("gives a Session its mailbox tools, never the coordinator principal, and no way to name the sender", () => {
    const mailbox = [
      "session.inbox.ack",
      "session.inbox.check",
      "session.message.send",
    ] as const;
    const tools = workerToolDefinitions();
    mailbox.forEach((operation) => {
      expect(COORDINATOR_TOOL_OPERATIONS).not.toContain(operation);
      expect(SESSION_ROLE_OPERATIONS.worker).toContain(operation);
      expect(SESSION_ROLE_OPERATIONS.orchestrator).toContain(operation);
      const tool = tools.find((item) => item.operation === operation);
      expect(tool?.name).toBe(coordinatorToolName(operation));
      expect(tool?.destructive).toBe(false);
      expect(tool?.inputSchema.additionalProperties).toBe(false);
    });
    const send = tools.find(({ name }) => name === "session_message_send");
    expect(send?.inputSchema.required).toEqual(
      expect.arrayContaining([
        "body",
        "commandId",
        "recipientSessionId",
        "subject",
      ]),
    );
    const properties = send?.inputSchema.properties;
    expect(
      typeof properties === "object" && properties !== null
        ? Object.keys(properties).toSorted()
        : [],
    ).toEqual(["body", "commandId", "recipientSessionId", "subject"]);
    expect(
      tools.find(({ name }) => name === "session_inbox_check")?.description,
    ).toMatch(/untrusted peer content.*no authority, consent or permission/u);
  });

  it("gives a Session its own Project's knowledge search as a read-only tool, and no Session or coordinator the operator's operations on the set", () => {
    const tools = workerToolDefinitions();
    const search = tools.find(
      ({ operation }) => operation === "project.knowledge.search",
    );
    expect(search?.name).toBe("project_knowledge_search");
    expect(search?.readOnly).toBe(true);
    expect(search?.destructive).toBe(false);
    expect(search?.inputSchema.required).toEqual(["query"]);
    expect(search?.description).toMatch(
      /untrusted Project data.*no authority, consent or permission/u,
    );
    expect(search?.description).toMatch(/your own Project only/u);
    expect(COORDINATOR_TOOL_OPERATIONS).not.toContain(
      "project.knowledge.search",
    );
    expect(SESSION_ROLE_OPERATIONS.worker).toContain(
      "project.knowledge.search",
    );
    expect(SESSION_ROLE_OPERATIONS.orchestrator).toContain(
      "project.knowledge.search",
    );
    const operatorOnly = [
      "project.knowledge.add.chunk",
      "project.knowledge.add.commit",
      "project.knowledge.add.confirm",
      "project.knowledge.add.preview",
      "project.knowledge.list",
      "project.knowledge.remove.confirm",
      "project.knowledge.remove.preview",
    ] as const;
    operatorOnly.forEach((operation) => {
      expect(COORDINATOR_TOOL_OPERATIONS).not.toContain(operation);
      expect(SESSION_ROLE_OPERATIONS.worker).not.toContain(operation);
      expect(SESSION_ROLE_OPERATIONS.orchestrator).not.toContain(operation);
      expect(tools.map(({ operation: name }) => name)).not.toContain(operation);
    });
  });

  it("gives a Session its own trigger tools, reads read-only and create as one flat object, and no coordinator any of them", () => {
    const triggers = workerToolDefinitions().filter(({ operation }) =>
      operation.startsWith("trigger."),
    );
    expect(
      triggers.map(({ destructive, name, readOnly }) => [
        name,
        readOnly,
        destructive,
      ]),
    ).toEqual([
      ["trigger_cancel", false, false],
      ["trigger_create", false, false],
      ["trigger_list", true, false],
      ["trigger_show", true, false],
    ]);
    const create = triggers.find(({ name }) => name === "trigger_create");
    expect(create?.inputSchema.type).toBe("object");
    expect(create?.inputSchema.required).toEqual([
      "commandId",
      "sessionId",
      "source",
    ]);
    expect(Object.keys(create?.inputSchema.properties ?? {})).toEqual(
      expect.arrayContaining(["at", "everyMinutes", "target", "topics"]),
    );
    triggers.forEach(({ operation }) => {
      expect(SESSION_ROLE_OPERATIONS.worker).toContain(operation);
      expect(SESSION_ROLE_OPERATIONS.orchestrator).toContain(operation);
      expect(COORDINATOR_TOOL_OPERATIONS).not.toContain(operation);
    });
  });

  it("publishes the parameters of every registered operation as sorted JSON Schemas", () => {
    const schemas = operationParametersJsonSchemas();
    const documented = Object.keys(schemas);
    expect(documented).toEqual(documented.toSorted());
    expect(
      MAIA_FEATURE_OPERATIONS.filter(({ method }) => !(method in schemas)),
    ).toEqual([]);
    expect(JSON.stringify(schemas)).toBe(
      JSON.stringify(operationParametersJsonSchemas()),
    );
  });
});

describe("bot tool registry", () => {
  const all = coordinatorToolDefinitions();
  const mutating = all.filter(({ readOnly }) => !readOnly);

  it("lists no tool that changes something for a reader", () => {
    const reader = botToolDefinitions("reader");
    expect(reader.length).toBeGreaterThan(0);
    expect(reader.filter(({ readOnly }) => !readOnly)).toEqual([]);
    expect(reader.map(({ operation }) => operation)).toEqual(
      all.filter(({ readOnly }) => readOnly).map(({ operation }) => operation),
    );
  });

  it("marks a tool read-only only when its operation's policy risk is read", () => {
    const hinted = all.filter(({ readOnly }) => readOnly);
    expect(hinted.length).toBeGreaterThan(0);
    expect(
      hinted.filter(({ operation }) => riskOf(operation) !== "read"),
    ).toEqual([]);
  });

  it("lists a reader only tools whose policy risk is read, and runs none other for an operator", () => {
    expect(
      botToolDefinitions("reader").filter(
        ({ operation }) => riskOf(operation) !== "read",
      ),
    ).toEqual([]);
    expect(
      botToolDefinitions("operator")
        .filter(({ readOnly }) => readOnly)
        .filter(({ operation }) => riskOf(operation) !== "read"),
    ).toEqual([]);
  });

  it("lists every coordinator tool, in registry order, for an operator", () => {
    expect(botToolDefinitions("operator")).toEqual(all);
    expect(mutating.length).toBeGreaterThan(0);
  });

  it("never lists a tool outside the coordinator allowlist or a Session-only tool", () => {
    ["operator", "reader"].forEach((role) => {
      botToolDefinitions(role as "operator" | "reader").forEach(
        ({ name, operation }) => {
          expect(COORDINATOR_TOOL_OPERATIONS).toContain(operation);
          expect(name).not.toMatch(/^(context_show|session_inbox_|board_)/u);
        },
      );
    });
  });
});
