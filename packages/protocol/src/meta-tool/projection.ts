import type * as Schema from "effect/Schema";

import {
  coordinatorToolName,
  type WorkerToolDefinition,
} from "../coordinator-tool/index.js";
import type {
  MaiaFeatureDescriptor,
  MaiaFeatureOperationDescriptor,
  MaiaFeatureRiskPolicy,
} from "../feature/index.js";
import { inputSchemaFor } from "../runtime-schema/effect-schema.js";

import type {
  MetaToolCallResult,
  MetaToolDescribeResult,
  MetaToolDescription,
  MetaToolGrant,
  MetaToolInvocation,
  MetaToolSearchEntry,
  MetaToolSearchInput,
  MetaToolSearchResult,
} from "./contract.js";
import {
  metaToolAskInputEffectSchema,
  metaToolDescribeInputEffectSchema,
  metaToolInvocationEffectSchema,
  metaToolSearchInputEffectSchema,
  metaToolWaitInputEffectSchema,
} from "./effect-schema.js";
import {
  DEFAULT_META_TOOL_SEARCH_RESULTS,
  MAX_META_TOOL_SUMMARY_LENGTH,
  META_TOOL_NAMES,
  type MetaToolName,
  type MetaToolRiskClass,
} from "./policy.js";

/** One registry feature: the domain its operations file under, with their policies. */
export type MetaToolCatalogDomain = Pick<MaiaFeatureDescriptor, "id"> & {
  readonly operations: readonly (Pick<
    MaiaFeatureOperationDescriptor,
    "policy"
  > & { readonly method: string })[];
};

/**
 * One tool of the caller's own surface, as `coordinatorToolDefinitions`,
 * `botToolDefinitions` or `workerToolDefinitions` give it: its description
 * and parameter schema are that surface's, never another's.
 */
export type MetaToolCallerTool = Pick<
  WorkerToolDefinition,
  "description" | "inputSchema"
> & { readonly operation: string };

/** One of the six tools an agent lists, whatever the catalog holds. */
export type MetaToolDefinition = {
  readonly description: string;
  readonly destructive: boolean;
  readonly inputSchema: Readonly<Record<string, unknown>>;
  readonly name: MetaToolName;
  readonly readOnly: boolean;
};

/**
 * What the six tools expose to one grant: the tools, the search entries in
 * operation order, each operation's description by ID, and the operations
 * whose `commandId` parameter the invocation's own command ID supplies.
 */
export type MetaToolContext = {
  readonly commandBound: ReadonlySet<string>;
  readonly descriptions: ReadonlyMap<string, MetaToolDescription>;
  readonly entries: readonly MetaToolSearchEntry[];
  readonly tools: readonly MetaToolDefinition[];
};

const TOOLS: Readonly<
  Record<
    MetaToolName,
    Pick<MetaToolDefinition, "description" | "readOnly"> & {
      readonly input: Schema.Top;
    }
  >
> = {
  ask: {
    description:
      "Ask a person to confirm an operation you may not run yourself; returns the ask's ID.",
    input: metaToolAskInputEffectSchema,
    readOnly: false,
  },
  call: {
    description:
      "Run an R0 or R1 operation by ID with its parameters and a command ID; an R2 or R3 one answers ask-required.",
    input: metaToolInvocationEffectSchema,
    readOnly: false,
  },
  describe: {
    description:
      "Read one operation by ID: its risk class, description and parameter schema.",
    input: metaToolDescribeInputEffectSchema,
    readOnly: true,
  },
  preview: {
    description:
      "Show what an operation would change, without running it, and whether call or ask runs it.",
    input: metaToolInvocationEffectSchema,
    readOnly: true,
  },
  search: {
    description:
      "Find the operations you may use by words in their ID, domain or description.",
    input: metaToolSearchInputEffectSchema,
    readOnly: true,
  },
  wait: {
    description:
      "Wait up to timeoutMs for a run or task to settle; answers its terminal state or timed-out.",
    input: metaToolWaitInputEffectSchema,
    readOnly: true,
  },
};

/**
 * The six tool definitions, in `META_TOOL_NAMES` order. `call` carries the
 * destructive hint unless every operation it may reach reads.
 */
export const metaToolDefinitions = (
  callDestructive = true,
): readonly MetaToolDefinition[] =>
  META_TOOL_NAMES.map((name) => {
    const { input, ...tool } = TOOLS[name];
    return {
      ...tool,
      destructive: name === "call" && callDestructive,
      inputSchema: inputSchemaFor(input),
      name,
    };
  });

/**
 * An operation's risk class from its registry policy. A reversible operation
 * a person's client must confirm counts as `R2`, so `call` never runs it.
 */
export const metaToolRiskClassOf = ({
  confirmation,
  risk,
}: Pick<MaiaFeatureRiskPolicy, "confirmation" | "risk">): MetaToolRiskClass => {
  if (risk === "destructive") return "R3";
  if (risk === "consequential" || confirmation !== "none") return "R2";
  return risk === "read" ? "R0" : "R1";
};

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Text that names an operation the grant hides, by ID or by tool name. */
const namesHidden = (text: string, hidden: ReadonlySet<string>): boolean =>
  (text.match(/[a-z][a-z0-9-]*(?:[._][a-z0-9-]+)+/gu) ?? []).some((token) =>
    hidden.has(token),
  );

/** A JSON value without a key, array item or text that names a hidden operation. */
const withoutHidden = (
  value: unknown,
  hidden: ReadonlySet<string>,
): unknown => {
  const kept = (item: unknown) =>
    typeof item !== "string" || !namesHidden(item, hidden);
  if (Array.isArray(value))
    return value.filter(kept).map((item) => withoutHidden(item, hidden));
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key, item]) => kept(key) && kept(item))
      .map(([key, item]) => [key, withoutHidden(item, hidden)]),
  );
};

const takesCommandId = ({
  properties,
}: Readonly<Record<string, unknown>>): boolean =>
  isRecord(properties) && "commandId" in properties;

/** The schema without the `commandId` the invocation supplies. */
const withoutCommandId = (
  schema: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> => {
  const { properties, required } = schema;
  if (!isRecord(properties)) return schema;
  const { commandId: _supplied, ...rest } = properties;
  return {
    ...schema,
    properties: rest,
    ...(Array.isArray(required)
      ? { required: required.filter((key) => key !== "commandId") }
      : {}),
  };
};

/** The first sentence of a description, cut to the summary bound. */
const summaryOf = (description: string): string => {
  const [sentence = description] = description.split(/(?<=\.)\s/u);
  return sentence.length <= MAX_META_TOOL_SUMMARY_LENGTH
    ? sentence
    : `${sentence.slice(0, MAX_META_TOOL_SUMMARY_LENGTH - 1)}…`;
};

const byOperation = (
  left: { readonly operation: string },
  right: { readonly operation: string },
): number =>
  Number(left.operation > right.operation) -
  Number(left.operation < right.operation);

type Visible = {
  readonly bound: boolean;
  readonly description: MetaToolDescription;
};

/** One caller tool the grant reaches, its text and schema stripped of every hidden operation. */
const visibleOf = (
  { description, inputSchema, operation }: MetaToolCallerTool,
  {
    domain,
    policy,
  }: { readonly domain: string; readonly policy: MaiaFeatureRiskPolicy },
  hidden: ReadonlySet<string>,
): Visible => {
  const bound =
    policy.idempotency === "command-id" && takesCommandId(inputSchema);
  const schema = withoutHidden(
    bound ? withoutCommandId(inputSchema) : inputSchema,
    hidden,
  );
  return {
    bound,
    description: {
      ...(namesHidden(description, hidden) ? {} : { description }),
      domain,
      inputSchema: isRecord(schema) ? schema : {},
      operation,
      risk: metaToolRiskClassOf(policy),
    },
  };
};

/** Each catalog operation's domain and policy, by ID. */
const policiesOf = (catalog: readonly MetaToolCatalogDomain[]) =>
  new Map(
    catalog.flatMap(({ id, operations }) =>
      operations.map(
        ({ method, policy }) => [method, { domain: id, policy }] as const,
      ),
    ),
  );

/** The caller tools the grant reaches, sorted by operation ID, each stripped of every other operation. */
const visibleTools = (
  catalog: readonly MetaToolCatalogDomain[],
  tools: readonly MetaToolCallerTool[],
  grant: MetaToolGrant,
): readonly Visible[] => {
  const policies = policiesOf(catalog);
  const granted = new Set([...grant.operations, ...grant.domains]);
  const reached = tools.flatMap((tool) => {
    const entry = policies.get(tool.operation);
    return entry !== undefined &&
      (granted.has(tool.operation) || granted.has(entry.domain))
      ? [{ entry, tool }]
      : [];
  });
  const shown = new Set(reached.map(({ tool }) => tool.operation));
  const hidden = new Set(
    [...policies.keys()]
      .filter((method) => !shown.has(method))
      .flatMap((method) => [method, coordinatorToolName(method)]),
  );
  return reached
    .map(({ entry, tool }) => visibleOf(tool, entry, hidden))
    .toSorted((left, right) =>
      byOperation(left.description, right.description),
    );
};

/**
 * The tool context one grant sees: the caller's own tools for the operations
 * the grant names, directly or by domain, sorted by operation ID, so the same
 * input always gives the same context. No ID, tool name, enum value or text
 * of another catalog operation survives in it. A tool the catalog lacks is
 * left out.
 */
export const metaToolContext = (
  catalog: readonly MetaToolCatalogDomain[],
  tools: readonly MetaToolCallerTool[],
  grant: MetaToolGrant,
): MetaToolContext => {
  const visible = visibleTools(catalog, tools, grant);
  const described = visible.map(({ description }) => description);
  return {
    commandBound: new Set(
      visible
        .filter(({ bound }) => bound)
        .map(({ description }) => description.operation),
    ),
    descriptions: new Map(described.map((entry) => [entry.operation, entry])),
    entries: described.map(({ description, domain, operation, risk }) => ({
      domain,
      operation,
      risk,
      ...(description === undefined ? {} : { summary: summaryOf(description) }),
    })),
    tools: metaToolDefinitions(described.some(({ risk }) => risk !== "R0")),
  };
};

const wordsOf = (text: string): readonly string[] =>
  text
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter((word) => word.length > 0);

/**
 * The entries whose ID, domain or description holds every query word. Those
 * with more words in their operation ID come first, then by operation ID.
 */
export const searchMetaToolContext = (
  context: MetaToolContext,
  { limit = DEFAULT_META_TOOL_SEARCH_RESULTS, query }: MetaToolSearchInput,
): MetaToolSearchResult => {
  const words = wordsOf(query);
  const matches = context.entries
    .map((entry) => {
      const text = [
        entry.operation,
        entry.domain,
        context.descriptions.get(entry.operation)?.description ?? "",
      ]
        .join(" ")
        .toLowerCase();
      const operation = entry.operation.toLowerCase();
      return {
        entry,
        matched: words.length > 0 && words.every((word) => text.includes(word)),
        score: words.filter((word) => operation.includes(word)).length,
      };
    })
    .filter(({ matched }) => matched)
    .toSorted((left, right) => right.score - left.score)
    .map(({ entry }) => entry);
  return {
    matches: matches.slice(0, limit),
    tool: "search",
    truncated: matches.length > limit,
  };
};

/** One operation inside the grant, or `not-found` for any other ID. */
export const describeMetaToolContext = (
  context: MetaToolContext,
  operation: string,
): MetaToolDescribeResult => {
  const description = context.descriptions.get(operation);
  return description === undefined
    ? { operation, outcome: "not-found", tool: "describe" }
    : { ...description, outcome: "described", tool: "describe" };
};

/**
 * The parameters an invocation reaches its operation with, under one retry
 * key: an operation keyed by command ID takes the invocation's own, and an
 * `input` that names another answers `command-id-conflict`. Any other
 * operation keeps `input` unchanged, so a lookup may name another command.
 */
export const bindMetaToolInvocation = (
  context: MetaToolContext,
  { commandId, input, operation }: MetaToolInvocation,
):
  | {
      readonly outcome: "bound";
      readonly parameters: Readonly<Record<string, unknown>>;
      readonly risk: MetaToolRiskClass;
    }
  | { readonly outcome: "command-id-conflict" | "not-found" } => {
  const risk = context.descriptions.get(operation)?.risk;
  if (risk === undefined) return { outcome: "not-found" };
  if (!context.commandBound.has(operation))
    return { outcome: "bound", parameters: input, risk };
  if (input.commandId !== undefined && input.commandId !== commandId)
    return { outcome: "command-id-conflict" };
  return { outcome: "bound", parameters: { ...input, commandId }, risk };
};

/**
 * Whether `call` may run: a direct risk inside the grant runs with its bound
 * parameters, an `R2` or `R3` one answers `ask-required`, and an ID outside
 * the grant or a second command ID answers as `bindMetaToolInvocation` does.
 */
export const gateMetaToolCall = (
  context: MetaToolContext,
  invocation: MetaToolInvocation,
):
  | Extract<
      MetaToolCallResult,
      { readonly outcome: "ask-required" | "command-id-conflict" | "not-found" }
    >
  | {
      readonly outcome: "run";
      readonly parameters: Readonly<Record<string, unknown>>;
      readonly risk: "R0" | "R1";
    } => {
  const { commandId, operation } = invocation;
  const bound = bindMetaToolInvocation(context, invocation);
  if (bound.outcome !== "bound")
    return { operation, outcome: bound.outcome, tool: "call" };
  const { parameters, risk } = bound;
  if (risk === "R0" || risk === "R1")
    return { outcome: "run", parameters, risk };
  return { commandId, operation, outcome: "ask-required", risk, tool: "call" };
};
