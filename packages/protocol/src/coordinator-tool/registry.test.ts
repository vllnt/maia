import * as JsonSchema from "effect/JsonSchema";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";

import {
  LOCAL_NODE_METHOD_EXPOSURE,
  LOCAL_NODE_REQUEST_METHODS,
} from "../local-node/index.js";

import {
  requestParametersEffectSchemas,
  withoutNullBranches,
} from "./input-schema.js";
import {
  COORDINATOR_TOOL_OPERATIONS,
  coordinatorToolDefinitions,
  coordinatorToolName,
} from "./registry.js";

const exposure = (operation: string): string | undefined =>
  Object.entries(LOCAL_NODE_METHOD_EXPOSURE).find(
    ([method]) => method === operation,
  )?.[1];

describe("coordinator tool registry", () => {
  it("reads a parameter schema for every request method", () => {
    const parameters = requestParametersEffectSchemas();
    expect([...parameters.keys()].toSorted()).toEqual(
      [...LOCAL_NODE_REQUEST_METHODS].toSorted(),
    );
  });

  it("exposes the coordinator loop and only turn.send among human-only methods", () => {
    expect(COORDINATOR_TOOL_OPERATIONS).toContain("turn.wait");
    expect(
      COORDINATOR_TOOL_OPERATIONS.filter(
        (operation) => exposure(operation) === "human-only",
      ),
    ).toEqual(["turn.send"]);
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
