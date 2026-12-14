import { describe, expect, it } from "vitest";

import {
  coordinatorToolDefinitions,
  coordinatorToolName,
  operationParametersJsonSchemas,
  workerToolDefinitions,
} from "../coordinator-tool/index.js";
import {
  MAIA_FEATURE_OPERATIONS,
  MAIA_FEATURE_REGISTRY,
} from "../feature/index.js";

import {
  metaToolCallResultSchema,
  metaToolDescribeResultSchema,
  metaToolSearchResultSchema,
} from "./contract.js";
import { META_TOOL_NAMES } from "./policy.js";
import {
  bindMetaToolInvocation,
  describeMetaToolContext,
  gateMetaToolCall,
  type MetaToolCallerTool,
  type MetaToolCatalogDomain,
  type MetaToolContext,
  metaToolContext,
  metaToolDefinitions,
  metaToolRiskClassOf,
  searchMetaToolContext,
} from "./projection.js";

/**
 * The most bytes the six tools' names, descriptions and input schemas may
 * take, whatever the catalog holds. They measure 2,713 bytes, against
 * 45,454 for the 69 per-operation coordinator tools in the same shape. 4 KiB
 * leaves headroom for wording without letting the list grow with the catalog.
 */
const MAX_TOOL_LIST_BYTES = 4096;

const RISKS = ["read", "reversible", "consequential", "destructive"] as const;

const methodOf = (index: number) =>
  `domain${String(index % 40).padStart(2, "0")}.operation${String(index).padStart(4, "0")}.run`;

/** `count` operations over 40 domains, listed in reverse to prove the context sorts them. */
const syntheticCatalog = (count: number): readonly MetaToolCatalogDomain[] =>
  Array.from({ length: 40 }, (_, domain) => ({
    id: `domain${String(domain).padStart(2, "0")}`,
    operations: Array.from({ length: count }, (_, index) => {
      const risk = RISKS[index % RISKS.length] ?? "read";
      return {
        method: methodOf(index),
        policy: {
          confirmation:
            risk === "read" || risk === "reversible"
              ? "none"
              : "trusted-client-required",
          effectClass: "none",
          idempotency: "command-id",
          ownReceipt: false,
          receipt: "none",
          releaseQualified: false,
          revisionGuard: false,
          risk,
        },
      } as const;
    })
      .filter((_, index) => index % 40 === domain)
      .toReversed(),
  })).toReversed();

const syntheticTools = (count: number): readonly MetaToolCallerTool[] =>
  Array.from({ length: count }, (_, index) => ({
    description: `Operation ${String(index)} changes one synthetic resource. ${"More detail. ".repeat(12)}`,
    inputSchema: {
      additionalProperties: false,
      properties: { commandId: { type: "string" }, name: { type: "string" } },
      required: ["commandId", "name"],
      type: "object",
    },
    operation: methodOf(index),
  }));

const everything = (catalog: readonly MetaToolCatalogDomain[]) => ({
  domains: catalog.map(({ id }) => id),
  operations: [],
});

const only = (operation: string) => ({ domains: [], operations: [operation] });

const listBytes = (
  tools: readonly {
    readonly description: string;
    readonly inputSchema: unknown;
    readonly name: string;
  }[],
) =>
  new TextEncoder().encode(
    JSON.stringify({
      tools: tools.map(({ description, inputSchema, name }) => ({
        description,
        inputSchema,
        name,
      })),
    }),
  ).byteLength;

const serialized = (context: MetaToolContext) =>
  JSON.stringify({
    ...context,
    commandBound: [...context.commandBound],
    descriptions: [...context.descriptions],
  });

/** Every other registry operation the serialized context names, by ID or tool name. */
const disclosed = (context: MetaToolContext, operation: string) => {
  const text = serialized(context);
  return MAIA_FEATURE_OPERATIONS.flatMap(({ method }) => [
    method,
    coordinatorToolName(method),
  ])
    .filter(
      (name) => name !== operation && name !== coordinatorToolName(operation),
    )
    .filter((name) =>
      new RegExp(
        `(?<![a-z0-9._-])${name.replaceAll(".", "\\.")}(?![a-z0-9-]|[._][a-z0-9])`,
        "u",
      ).test(text),
    );
};

/** Every operation's own parameter schema, as a paired client's surface would carry it. */
const parameterTools = (): readonly MetaToolCallerTool[] =>
  Object.entries(operationParametersJsonSchemas()).map(
    ([operation, inputSchema]) => ({
      description: `Runs ${operation}.`,
      inputSchema,
      operation,
    }),
  );

const callOf = (context: MetaToolContext) =>
  context.tools.find(({ name }) => name === "call");

const searchSynthetic = (context: MetaToolContext) =>
  searchMetaToolContext(context, { limit: 20, query: "run synthetic" });

describe("meta-tool definitions", () => {
  it("lists exactly the six tools, in order, with an object input schema each", () => {
    const tools = metaToolDefinitions();
    expect(tools.map(({ name }) => name)).toEqual([...META_TOOL_NAMES]);
    expect(tools).toHaveLength(6);
    expect(tools.map(({ inputSchema }) => inputSchema.type)).toEqual(
      tools.map(() => "object"),
    );
    expect(
      tools.filter(({ readOnly }) => !readOnly).map(({ name }) => name),
    ).toEqual(["call", "ask"]);
  });

  it("keeps the tool list under a fixed byte bound for a 1,000-operation catalog", () => {
    const large = metaToolContext(
      syntheticCatalog(1000),
      syntheticTools(1000),
      everything(syntheticCatalog(1000)),
    );
    const small = metaToolContext(
      syntheticCatalog(10),
      syntheticTools(10),
      everything(syntheticCatalog(10)),
    );
    expect(large.entries).toHaveLength(1000);
    expect(large.tools).toHaveLength(6);
    expect(listBytes(large.tools)).toBeLessThanOrEqual(MAX_TOOL_LIST_BYTES);
    expect(listBytes(large.tools)).toBe(listBytes(small.tools));
    expect(listBytes(large.tools) * 10).toBeLessThan(
      listBytes(coordinatorToolDefinitions()),
    );
  });

  it("marks call destructive unless every operation it may reach reads", () => {
    const coordinator = coordinatorToolDefinitions();
    const archive = metaToolContext(
      MAIA_FEATURE_REGISTRY,
      coordinator,
      only("session.archive"),
    );
    const reads = metaToolContext(
      MAIA_FEATURE_REGISTRY,
      coordinator,
      only("session.show"),
    );
    expect(callOf(archive)?.destructive).toBe(true);
    expect(callOf(reads)?.destructive).toBe(false);
    expect(
      gateMetaToolCall(archive, {
        commandId: "cmd_01",
        input: {},
        operation: "session.archive",
      }),
    ).toMatchObject({ outcome: "run", risk: "R1" });
    expect(
      metaToolDefinitions().find(({ name }) => name === "call")?.destructive,
    ).toBe(true);
  });
});

describe("meta-tool context", () => {
  const catalog = syntheticCatalog(80);
  const tools = syntheticTools(80);

  it("maps registry risk to a risk class, a confirmed reversible one to R2", () => {
    expect(
      (
        [
          { confirmation: "none", risk: "read" },
          { confirmation: "none", risk: "reversible" },
          { confirmation: "trusted-client-required", risk: "reversible" },
          { confirmation: "trusted-client-required", risk: "consequential" },
          { confirmation: "trusted-client-required", risk: "destructive" },
        ] as const
      ).map((policy) => metaToolRiskClassOf(policy)),
    ).toEqual(["R0", "R1", "R2", "R2", "R3"]);
  });

  it("answers an R2 or R3 call with ask-required and runs only R0 and R1", () => {
    const context = metaToolContext(catalog, tools, everything(catalog));
    const gate = (index: number) =>
      gateMetaToolCall(context, {
        commandId: "cmd_01",
        input: { name: "n" },
        operation: methodOf(index),
      });
    expect(gate(2)).toEqual({
      commandId: "cmd_01",
      operation: methodOf(2),
      outcome: "ask-required",
      risk: "R2",
      tool: "call",
    });
    expect(gate(3)).toMatchObject({ outcome: "ask-required", risk: "R3" });
    expect(metaToolCallResultSchema.safeParse(gate(2)).success).toBe(true);
    expect(gate(0)).toMatchObject({ outcome: "run", risk: "R0" });
    expect(gate(1)).toMatchObject({ outcome: "run", risk: "R1" });
  });

  it("hides every operation outside the grant from search, describe and call", () => {
    const granted = methodOf(5);
    const context = metaToolContext(catalog, tools, {
      domains: ["domain07"],
      operations: [granted],
    });
    expect(context.entries.map(({ operation }) => operation)).toEqual([
      granted,
      methodOf(7),
      methodOf(47),
    ]);
    const outside = methodOf(6);
    expect(
      searchMetaToolContext(context, { query: "operation0006" }).matches,
    ).toEqual([]);
    expect(
      searchMetaToolContext(context, { query: "domain06" }).matches,
    ).toEqual([]);
    const described = describeMetaToolContext(context, outside);
    expect(described).toEqual({
      operation: outside,
      outcome: "not-found",
      tool: "describe",
    });
    expect(metaToolDescribeResultSchema.safeParse(described).success).toBe(
      true,
    );
    expect(
      gateMetaToolCall(context, {
        commandId: "cmd_01",
        input: {},
        operation: outside,
      }),
    ).toEqual({ operation: outside, outcome: "not-found", tool: "call" });
    expect(describeMetaToolContext(context, granted)).toMatchObject({
      domain: "domain05",
      outcome: "described",
      risk: "R1",
    });
    expect(
      metaToolContext(catalog, tools, { domains: [], operations: [] }).entries,
    ).toEqual([]);
    expect(metaToolContext(catalog, [], everything(catalog)).entries).toEqual(
      [],
    );
  });

  it("names no other registry operation anywhere in a one-operation grant's context", () => {
    const surfaces = [
      coordinatorToolDefinitions(),
      workerToolDefinitions(),
      parameterTools(),
    ];
    const leaks = surfaces.flatMap((surface) =>
      surface.flatMap(({ operation }) => {
        const names = disclosed(
          metaToolContext(MAIA_FEATURE_REGISTRY, surface, only(operation)),
          operation,
        );
        return names.length === 0
          ? []
          : [`${operation}: ${names.slice(0, 3).join(", ")}`];
      }),
    );
    expect(leaks).toEqual([]);
    const receipts = metaToolContext(
      MAIA_FEATURE_REGISTRY,
      parameterTools(),
      only("receipt.list"),
    );
    expect(
      JSON.stringify(receipts.descriptions.get("receipt.list")?.inputSchema),
    ).not.toContain("session.create");
    const commands = metaToolContext(
      MAIA_FEATURE_REGISTRY,
      coordinatorToolDefinitions(),
      only("session.command.list"),
    );
    expect(
      searchMetaToolContext(commands, { query: "session command" }).matches,
    ).toEqual([
      {
        domain: "session-command",
        operation: "session.command.list",
        risk: "R0",
      },
    ]);
  });

  it("takes each surface's own description and parameters", () => {
    const coordinator = coordinatorToolDefinitions();
    const worker = workerToolDefinitions();
    const shared = coordinator.filter(({ description, operation }) =>
      worker.some(
        (tool) =>
          tool.operation === operation && tool.description !== description,
      ),
    );
    const describedBy = (
      surface: readonly MetaToolCallerTool[],
      operation: string,
    ) => [
      metaToolContext(
        MAIA_FEATURE_REGISTRY,
        surface,
        only(operation),
      ).descriptions.get(operation)?.description,
      surface.find((tool) => tool.operation === operation)?.description,
    ];
    const pairs = shared.map(({ operation }) => [
      ...describedBy(coordinator, operation),
      ...describedBy(worker, operation),
    ]);
    expect(
      pairs.filter(([own, , theirs]) => own && theirs).length,
    ).toBeGreaterThan(0);
    expect(
      pairs.filter(
        ([coordinatorSaid, coordinatorOwn, workerSaid, workerOwn]) =>
          (coordinatorSaid !== undefined &&
            coordinatorSaid !== coordinatorOwn) ||
          (workerSaid !== undefined && workerSaid !== workerOwn),
      ),
    ).toEqual([]);
    const show = metaToolContext(
      MAIA_FEATURE_REGISTRY,
      coordinator,
      only("session.show"),
    );
    expect(
      Object.keys(
        Reflect.get(
          show.descriptions.get("session.show")?.inputSchema ?? {},
          "properties",
        ) ?? {},
      ),
    ).toEqual(["sessionId"]);
  });

  it("keys a command-ID operation's retries by the invocation's command ID alone", () => {
    const coordinator = coordinatorToolDefinitions();
    const context = metaToolContext(MAIA_FEATURE_REGISTRY, coordinator, {
      domains: [],
      operations: ["receipt.get", "session.rename"],
    });
    const rename = { commandId: "outer", operation: "session.rename" } as const;
    const fields = {
      expectedRevision: "1",
      sessionId: "session_01",
      title: "Example",
    };
    const schema = context.descriptions.get("session.rename")?.inputSchema;
    expect(JSON.stringify(schema)).not.toContain("commandId");
    expect(
      gateMetaToolCall(context, {
        ...rename,
        input: { ...fields, commandId: "inner" },
      }),
    ).toEqual({
      operation: "session.rename",
      outcome: "command-id-conflict",
      tool: "call",
    });
    expect(
      metaToolCallResultSchema.safeParse(
        gateMetaToolCall(context, {
          ...rename,
          input: { ...fields, commandId: "inner" },
        }),
      ).success,
    ).toBe(true);
    expect(
      [fields, { ...fields, commandId: "outer" }].map((input) =>
        bindMetaToolInvocation(context, { ...rename, input }),
      ),
    ).toEqual(
      [1, 2].map(() => ({
        outcome: "bound",
        parameters: { ...fields, commandId: "outer" },
        risk: "R1",
      })),
    );
    expect(
      bindMetaToolInvocation(context, {
        commandId: "outer",
        input: { commandId: "cmd_other" },
        operation: "receipt.get",
      }),
    ).toEqual({
      outcome: "bound",
      parameters: { commandId: "cmd_other" },
      risk: "R0",
    });
    expect(
      JSON.stringify(context.descriptions.get("receipt.get")?.inputSchema),
    ).toContain("commandId");
  });

  it("gives the same output for the same catalog and grant, in operation order", () => {
    const grant = everything(catalog);
    const first = metaToolContext(catalog, tools, grant);
    const shuffled = metaToolContext(
      catalog
        .map((domain) => ({
          ...domain,
          operations: domain.operations.toReversed(),
        }))
        .toReversed(),
      tools.toReversed(),
      { ...grant, domains: grant.domains.toReversed() },
    );
    expect(serialized(shuffled)).toBe(serialized(first));
    const operations = first.entries.map(({ operation }) => operation);
    expect(operations).toEqual(operations.toSorted());
    expect(searchSynthetic(shuffled)).toEqual(searchSynthetic(first));
    expect(
      searchSynthetic(first).matches.map(({ operation }) => operation),
    ).toEqual(operations.slice(0, 20));
  });

  it("ranks matches in the operation ID before description-only matches", () => {
    const domain = catalog.filter(({ id }) => id === "domain00");
    const context = metaToolContext(
      domain,
      [
        {
          description: "Lists what operation0040 reads.",
          inputSchema: {},
          operation: methodOf(0),
        },
        {
          description: "Reads one item.",
          inputSchema: {},
          operation: methodOf(40),
        },
      ],
      { domains: ["domain00"], operations: [] },
    );
    const found = (query: string) =>
      searchMetaToolContext(context, { query }).matches.map(
        ({ operation }) => operation,
      );
    expect(found("Operation0040")).toEqual([methodOf(40), methodOf(0)]);
    expect(found("reads")).toEqual([methodOf(0), methodOf(40)]);
    expect(found("--")).toEqual([]);
  });

  it("projects the real registry into results its schemas accept", () => {
    const context = metaToolContext(
      MAIA_FEATURE_REGISTRY,
      coordinatorToolDefinitions(),
      everything(MAIA_FEATURE_REGISTRY),
    );
    expect(context.entries).toHaveLength(coordinatorToolDefinitions().length);
    expect(
      context.entries.filter(
        ({ operation }) =>
          !metaToolDescribeResultSchema.safeParse(
            describeMetaToolContext(context, operation),
          ).success,
      ),
    ).toEqual([]);
    const read = searchMetaToolContext(context, {
      limit: 20,
      query: "session",
    });
    expect(metaToolSearchResultSchema.safeParse(read).success).toBe(true);
    expect(read.matches.length).toBeGreaterThan(0);
  });
});
