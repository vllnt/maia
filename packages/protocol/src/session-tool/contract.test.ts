import { describe, expect, it } from "vitest";

import { workerToolDefinitions } from "../coordinator-tool/index.js";
import { agentExposureOf, MAIA_FEATURE_OPERATIONS } from "../feature/index.js";
import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
} from "../local-node/index.js";
import { SESSION_ROLE_OPERATIONS } from "../session-guard/index.js";

import {
  sessionToolsShowParametersSchema as parameters,
  sessionToolsShowResultSchema as result,
} from "./contract.js";
import { SESSION_TOOL_FEATURE } from "./feature.js";
import { SESSION_TOOL_GROUP_IDS, SESSION_TOOL_GROUPS } from "./groups.js";

/** One listed tool may cost a Session this much of its context, schema included. */
const MAX_TOOL_BYTES = 3072;
/** A description says what the tool does and when; the schema carries the rest. */
const MAX_DESCRIPTION_BYTES = 768;

const shown = {
  loaded: ["board"],
  method: "session.tools.show",
  offered: [
    {
      group: "secrets",
      scope: "session",
      summary: SESSION_TOOL_GROUPS.secrets.summary,
      tools: ["secret_request"],
    },
  ],
  tools: ["context_show", "session_tools_show", "board_task_list"],
  unavailable: ["spawn"],
} as const;

describe("session.tools.show parameters", () => {
  it("takes no argument or the groups to load, and nothing else", () => {
    expect(parameters.safeParse({}).success).toBe(true);
    expect(parameters.safeParse({ load: [] }).success).toBe(true);
    expect(
      parameters.safeParse({ load: [...SESSION_TOOL_GROUP_IDS] }).success,
    ).toBe(true);
    [
      { load: ["everything"] },
      { load: "board" },
      { load: [...SESSION_TOOL_GROUP_IDS, "board"] },
      { sessionId: "session_01" },
    ].forEach((input) => {
      expect(parameters.safeParse(input).success).toBe(false);
    });
  });

  it("is a Node request that names no Session: the credential says whose tools", () => {
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "session.tools.show",
        parameters: { load: ["board"] },
      }).success,
    ).toBe(true);
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "session.tools.show",
        parameters: { load: ["board"], sessionId: "session_01" },
      }).success,
    ).toBe(false);
  });
});

describe("session.tools.show result", () => {
  it("names the tool list, the loaded groups and what stays on offer", () => {
    expect(result.safeParse(shown).success).toBe(true);
    expect(localNodeSuccessResultSchema.safeParse(shown).success).toBe(true);
  });

  it("refuses an unknown group, a name no MCP tool has and a missing list", () => {
    const { tools, ...withoutTools } = shown;
    [
      withoutTools,
      { ...shown, tools: [...tools, "Session.Create"] },
      { ...shown, loaded: ["everything"] },
      { ...shown, offered: [{ ...shown.offered[0], scope: "organisation" }] },
      { ...shown, offered: [{ ...shown.offered[0], summary: "" }] },
    ].forEach((value) => {
      expect(result.safeParse(value).success).toBe(false);
    });
  });
});

describe("the Session tool descriptor", () => {
  const [operation] = SESSION_TOOL_FEATURE.operations;

  it("is a read both Session roles hold and no other surface carries", () => {
    expect(operation.policy.risk).toBe("read");
    expect(operation.projections).toMatchObject({
      cli: false,
      coordinator: false,
      paired: false,
      session: { group: "core", readOnly: true },
      voice: false,
    });
    expect(agentExposureOf("session.tools.show").access).toBe("unsupported");
    expect(SESSION_ROLE_OPERATIONS.worker).toContain("session.tools.show");
    expect(SESSION_ROLE_OPERATIONS.orchestrator).toContain(
      "session.tools.show",
    );
    expect(
      MAIA_FEATURE_OPERATIONS.filter(
        ({ method }) => method === "session.tools.show",
      ),
    ).toHaveLength(1);
  });

  it("is a Session tool whose schema names every group", () => {
    const tool = workerToolDefinitions().find(
      ({ name }) => name === "session_tools_show",
    );
    expect(tool).toMatchObject({
      destructive: false,
      operation: "session.tools.show",
      readOnly: true,
      sdkOperation: "call",
    });
    expect(JSON.stringify(tool?.inputSchema)).toContain(
      JSON.stringify(SESSION_TOOL_GROUP_IDS),
    );
    SESSION_TOOL_GROUP_IDS.filter((group) => group !== "core").forEach(
      (group) => {
        expect(tool?.description).toContain(group);
      },
    );
  });
});

describe("the tool groups", () => {
  it("lists every group once, each with a scope and a one-line summary", () => {
    expect([...SESSION_TOOL_GROUP_IDS]).toEqual(
      Object.keys(SESSION_TOOL_GROUPS).toSorted(),
    );
    Object.values(SESSION_TOOL_GROUPS).forEach(({ summary }) => {
      expect(summary.length).toBeGreaterThan(0);
      expect(summary.length).toBeLessThanOrEqual(160);
      expect(summary).not.toContain("\n");
    });
  });

  it("gives every Session operation a group in its feature descriptor", () => {
    const ungrouped = SESSION_ROLE_OPERATIONS.orchestrator.filter(
      (method) =>
        !MAIA_FEATURE_OPERATIONS.some(
          (entry) => entry.method === method && "session" in entry.projections,
        ),
    );
    expect(ungrouped).toEqual([]);
  });
});

describe("what one tool may cost", () => {
  const encoder = new TextEncoder();
  const bytes = (value: unknown): number =>
    encoder.encode(JSON.stringify(value)).length;

  it("keeps every Session tool and its description within a fixed size", () => {
    const tools = workerToolDefinitions("orchestrator");
    expect(
      tools
        .filter(
          ({ description, inputSchema, name }) =>
            bytes({ description, inputSchema, name }) > MAX_TOOL_BYTES,
        )
        .map(({ name }) => name),
    ).toEqual([]);
    expect(
      tools
        .filter(({ description }) => bytes(description) > MAX_DESCRIPTION_BYTES)
        .map(({ name }) => name),
    ).toEqual([]);
  });
});
