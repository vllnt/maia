import { describe, expect, it } from "vitest";

import { operationParametersJsonSchemas } from "../coordinator-tool/index.js";
import {
  MAIA_FEATURE_OPERATIONS,
  MAIA_FEATURE_REGISTRY,
} from "../feature/index.js";

import {
  metaToolCallResultSchema,
  metaToolDescribeResultSchema,
  metaToolSearchResultSchema,
} from "./contract.js";
import { MAX_META_TOOL_SEARCH_RESULTS, META_TOOL_NAMES } from "./policy.js";
import {
  describeMetaToolContext,
  gateMetaToolCall,
  type MetaToolCatalogDomain,
  type MetaToolCatalogOperation,
  metaToolContext,
  metaToolDefinitions,
  metaToolRiskClassOf,
  searchMetaToolContext,
} from "./projection.js";

/**
 * The most bytes an agent's serialized tool list may take, whatever the
 * catalog holds: the six definitions measure 2,931 bytes, against 45,454 for
 * the 69 per-operation coordinator tools they replace. 4 KiB leaves about
 * 40% headroom for wording and one more field per tool, and stays under a
 * tenth of the list it replaces.
 */
const MAX_TOOL_LIST_BYTES = 4096;

/** The most bytes one full search answer may take: 20 entries with a 160-character summary each. */
const MAX_SEARCH_RESULT_BYTES = 6144;

const RISKS = ["read", "reversible", "consequential", "destructive"] as const;

const syntheticOperation = (index: number): MetaToolCatalogOperation => {
  const risk = RISKS[index % RISKS.length] ?? "read";
  return {
    method: `domain${String(index % 40).padStart(2, "0")}.operation${String(index).padStart(4, "0")}.run`,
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
    projections: {
      agent: { access: "eligible" },
      cli: false,
      coordinator: {
        description: `Operation ${String(index)} changes one synthetic resource and reports what it did. ${"More detail. ".repeat(12)}`,
        destructive: risk === "destructive",
        readOnly: risk === "read",
      },
      desktop: false,
      mobile: false,
      paired: false,
      voice: false,
    },
  };
};

/** A synthetic operation with its own ID and description. */
const named = (
  method: string,
  description: string,
): MetaToolCatalogOperation => {
  const base = syntheticOperation(0);
  return {
    ...base,
    method,
    projections: {
      ...base.projections,
      coordinator: { description, destructive: false, readOnly: true },
    },
  };
};

/** `count` operations over 40 domains, listed in reverse to prove the context sorts them. */
const syntheticCatalog = (count: number): readonly MetaToolCatalogDomain[] =>
  Array.from({ length: 40 }, (_, domain) => ({
    id: `domain${String(domain).padStart(2, "0")}`,
    operations: Array.from({ length: count }, (_, index) =>
      syntheticOperation(index),
    )
      .filter((_, index) => index % 40 === domain)
      .toReversed(),
  })).toReversed();

const schemasOf = (catalog: readonly MetaToolCatalogDomain[]) =>
  Object.fromEntries(
    catalog.flatMap(({ operations }) =>
      operations.map(({ method }) => [
        method,
        { additionalProperties: false, type: "object" },
      ]),
    ),
  );

const everything = (catalog: readonly MetaToolCatalogDomain[]) => ({
  domains: catalog.map(({ id }) => id),
  operations: [],
});

const bytes = (value: unknown): number =>
  new TextEncoder().encode(JSON.stringify(value)).byteLength;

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
    const large = syntheticCatalog(1000);
    const small = syntheticCatalog(10);
    const largeContext = metaToolContext(
      large,
      everything(large),
      schemasOf(large),
    );
    const smallContext = metaToolContext(
      small,
      everything(small),
      schemasOf(small),
    );
    expect(largeContext.entries).toHaveLength(1000);
    expect(largeContext.tools).toHaveLength(6);
    const listed = bytes({ tools: largeContext.tools });
    expect(listed).toBeLessThanOrEqual(MAX_TOOL_LIST_BYTES);
    expect(listed).toBe(bytes({ tools: smallContext.tools }));
    const search = searchMetaToolContext(largeContext, {
      limit: MAX_META_TOOL_SEARCH_RESULTS,
      query: "operation",
    });
    expect(search.matches).toHaveLength(MAX_META_TOOL_SEARCH_RESULTS);
    expect(search.truncated).toBe(true);
    expect(bytes(search)).toBeLessThanOrEqual(MAX_SEARCH_RESULT_BYTES);
    expect(metaToolSearchResultSchema.safeParse(search).success).toBe(true);
  });
});

describe("meta-tool context", () => {
  const catalog = syntheticCatalog(80);
  const schemas = schemasOf(catalog);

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
    const context = metaToolContext(catalog, everything(catalog), schemas);
    const gate = (operation: string) =>
      gateMetaToolCall(context, { commandId: "cmd_01", operation });
    const consequential = gate("domain02.operation0002.run");
    const destructive = gate("domain03.operation0003.run");
    expect(consequential).toEqual({
      commandId: "cmd_01",
      operation: "domain02.operation0002.run",
      outcome: "ask-required",
      risk: "R2",
      tool: "call",
    });
    expect(destructive).toMatchObject({ outcome: "ask-required", risk: "R3" });
    expect(metaToolCallResultSchema.safeParse(consequential).success).toBe(
      true,
    );
    expect(gate("domain00.operation0000.run")).toEqual({
      outcome: "run",
      risk: "R0",
    });
    expect(gate("domain01.operation0001.run")).toEqual({
      outcome: "run",
      risk: "R1",
    });
  });

  it("hides every operation outside the grant from search, describe and call", () => {
    const granted = "domain05.operation0005.run";
    const context = metaToolContext(
      catalog,
      { domains: ["domain07"], operations: [granted] },
      schemas,
    );
    expect(context.entries.map(({ operation }) => operation)).toEqual([
      "domain05.operation0005.run",
      "domain07.operation0007.run",
      "domain07.operation0047.run",
    ]);
    const outside = "domain06.operation0006.run";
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
      gateMetaToolCall(context, { commandId: "cmd_01", operation: outside }),
    ).toEqual({
      operation: outside,
      outcome: "not-found",
      tool: "call",
    });
    expect(describeMetaToolContext(context, granted)).toMatchObject({
      domain: "domain05",
      outcome: "described",
      risk: "R1",
    });
    expect(
      metaToolContext(catalog, { domains: [], operations: [] }, {}).entries,
    ).toEqual([]);
  });

  it("gives the same output for the same catalog and grant, in operation order", () => {
    const grant = everything(catalog);
    const first = metaToolContext(catalog, grant, schemas);
    const shuffled = metaToolContext(
      catalog
        .map((domain) => ({
          ...domain,
          operations: domain.operations.toReversed(),
        }))
        .toReversed(),
      { ...grant, domains: grant.domains.toReversed() },
      schemas,
    );
    expect(JSON.stringify(shuffled)).toBe(JSON.stringify(first));
    expect(JSON.stringify([...shuffled.descriptions])).toBe(
      JSON.stringify([...first.descriptions]),
    );
    const operations = first.entries.map(({ operation }) => operation);
    expect(operations).toEqual(operations.toSorted());
    const search = (context: typeof first) =>
      searchMetaToolContext(context, { limit: 20, query: "run synthetic" });
    expect(search(shuffled)).toEqual(search(first));
    expect(search(first).matches.map(({ operation }) => operation)).toEqual(
      operations.slice(0, 20),
    );
  });

  it("ranks matches in the operation ID before description-only matches", () => {
    const small = [
      {
        id: "lists",
        operations: [
          named("aaa.beta.run", "Lists every gamma."),
          named("zzz.gamma.list", "Reads one."),
        ],
      },
    ];
    const context = metaToolContext(small, everything(small), schemasOf(small));
    expect(
      searchMetaToolContext(context, { query: "Gamma" }).matches.map(
        ({ operation }) => operation,
      ),
    ).toEqual(["zzz.gamma.list", "aaa.beta.run"]);
    expect(
      searchMetaToolContext(context, { query: "gamma every" }).matches,
    ).toEqual([
      {
        domain: "lists",
        operation: "aaa.beta.run",
        risk: "R0",
        summary: "Lists every gamma.",
      },
    ]);
    expect(searchMetaToolContext(context, { query: "--" }).matches).toEqual([]);
  });

  it("fails on a granted operation without a request schema, naming it", () => {
    expect(() =>
      metaToolContext(catalog, { domains: ["domain00"], operations: [] }, {}),
    ).toThrow("No request schema for domain00.operation0040.run.");
  });

  it("projects the real registry into entries and descriptions its schemas accept", () => {
    const context = metaToolContext(
      MAIA_FEATURE_REGISTRY,
      everything(MAIA_FEATURE_REGISTRY),
      operationParametersJsonSchemas(),
    );
    expect(context.entries).toHaveLength(MAIA_FEATURE_OPERATIONS.length);
    const rejected = context.entries.filter(
      ({ operation }) =>
        !metaToolDescribeResultSchema.safeParse(
          describeMetaToolContext(context, operation),
        ).success,
    );
    expect(rejected).toEqual([]);
    const read = searchMetaToolContext(context, {
      limit: 20,
      query: "session",
    });
    expect(metaToolSearchResultSchema.safeParse(read).success).toBe(true);
    expect(read.matches.length).toBeGreaterThan(0);
  });
});
