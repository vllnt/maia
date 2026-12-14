import type * as Schema from "effect/Schema";

import type {
  MaiaFeatureDescriptor,
  MaiaFeatureOperationDescriptor,
  MaiaFeatureRiskPolicy,
} from "../feature/index.js";
import { inputSchemaFor } from "../runtime-schema/effect-schema.js";

import type {
  MetaToolCallInput,
  MetaToolCallResult,
  MetaToolDescribeResult,
  MetaToolDescription,
  MetaToolGrant,
  MetaToolSearchEntry,
  MetaToolSearchInput,
  MetaToolSearchResult,
} from "./contract.js";
import {
  metaToolAskInputEffectSchema,
  metaToolCallInputEffectSchema,
  metaToolDescribeInputEffectSchema,
  metaToolPreviewInputEffectSchema,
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

/** One catalog operation as the registry describes it; a synthetic catalog may name any method. */
export type MetaToolCatalogOperation = Pick<
  MaiaFeatureOperationDescriptor,
  "policy" | "projections"
> & { readonly method: string };

/** One registry feature: the domain its operations file under. */
export type MetaToolCatalogDomain = Pick<MaiaFeatureDescriptor, "id"> & {
  readonly operations: readonly MetaToolCatalogOperation[];
};

/** One of the six tools an agent lists, whatever the catalog holds. */
export type MetaToolDefinition = {
  readonly description: string;
  readonly destructive: boolean;
  readonly inputSchema: Readonly<Record<string, unknown>>;
  readonly name: MetaToolName;
  readonly readOnly: boolean;
};

/**
 * What the six tools expose to one grant: the tools themselves, the search
 * entries in operation order, and each operation's description by ID.
 */
export type MetaToolContext = {
  readonly descriptions: ReadonlyMap<string, MetaToolDescription>;
  readonly entries: readonly MetaToolSearchEntry[];
  readonly tools: readonly MetaToolDefinition[];
};

const TOOLS: Readonly<
  Record<
    MetaToolName,
    Omit<MetaToolDefinition, "inputSchema" | "name"> & {
      readonly input: Schema.Top;
    }
  >
> = {
  ask: {
    description:
      "Ask a person to confirm an operation you may not run yourself; returns the ask's ID.",
    destructive: false,
    input: metaToolAskInputEffectSchema,
    readOnly: false,
  },
  call: {
    description:
      "Run an R0 or R1 operation by ID with its parameters and a command ID; an R2 or R3 one answers ask-required.",
    destructive: false,
    input: metaToolCallInputEffectSchema,
    readOnly: false,
  },
  describe: {
    description:
      "Read one operation by ID: its risk class, description and parameter schema.",
    destructive: false,
    input: metaToolDescribeInputEffectSchema,
    readOnly: true,
  },
  preview: {
    description:
      "Show what an operation would change, without running it, and whether call or ask runs it.",
    destructive: false,
    input: metaToolPreviewInputEffectSchema,
    readOnly: true,
  },
  search: {
    description:
      "Find the operations you may use by words in their ID, domain or description.",
    destructive: false,
    input: metaToolSearchInputEffectSchema,
    readOnly: true,
  },
  wait: {
    description:
      "Wait up to timeoutMs for a run or task to settle; answers its terminal state or timed-out.",
    destructive: false,
    input: metaToolWaitInputEffectSchema,
    readOnly: true,
  },
};

/** The six tool definitions, in `META_TOOL_NAMES` order. */
export const metaToolDefinitions = (): readonly MetaToolDefinition[] =>
  META_TOOL_NAMES.map((name) => {
    const { input, ...tool } = TOOLS[name];
    return { ...tool, inputSchema: inputSchemaFor(input), name };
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

const descriptionOf = ({
  projections,
}: MetaToolCatalogOperation): string | undefined =>
  projections.session?.description ??
  (projections.coordinator === false
    ? undefined
    : projections.coordinator.description);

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

const describe = (
  domain: string,
  operation: MetaToolCatalogOperation,
  inputSchemas: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
): MetaToolDescription => {
  const inputSchema = inputSchemas[operation.method];
  if (inputSchema === undefined)
    throw new Error(`No request schema for ${operation.method}.`);
  const description = descriptionOf(operation);
  return {
    ...(description === undefined ? {} : { description }),
    domain,
    inputSchema,
    operation: operation.method,
    risk: metaToolRiskClassOf(operation.policy),
  };
};

const entryOf = ({
  description,
  domain,
  operation,
  risk,
}: MetaToolDescription): MetaToolSearchEntry => ({
  domain,
  operation,
  risk,
  ...(description === undefined ? {} : { summary: summaryOf(description) }),
});

/**
 * The tool context one grant sees: the operations it names, directly or by
 * domain, and no other, sorted by operation ID, so the same catalog and grant
 * always give the same context. `inputSchemas` holds each operation's
 * parameter JSON Schema by ID, as `operationParametersJsonSchemas` returns
 * them; an operation in the grant without one fails and names it.
 */
export const metaToolContext = (
  catalog: readonly MetaToolCatalogDomain[],
  grant: MetaToolGrant,
  inputSchemas: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
): MetaToolContext => {
  const operations = new Set(grant.operations);
  const domains = new Set(grant.domains);
  const described = catalog
    .flatMap(({ id, operations: members }) =>
      members
        .filter(({ method }) => domains.has(id) || operations.has(method))
        .map((operation) => describe(id, operation, inputSchemas)),
    )
    .toSorted(byOperation);
  return {
    descriptions: new Map(described.map((entry) => [entry.operation, entry])),
    entries: described.map(entryOf),
    tools: metaToolDefinitions(),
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
 * Whether `call` may run: a direct risk inside the grant runs, an `R2` or
 * `R3` one answers `ask-required`, and any other ID answers `not-found`.
 */
export const gateMetaToolCall = (
  context: MetaToolContext,
  { commandId, operation }: Pick<MetaToolCallInput, "commandId" | "operation">,
):
  | Extract<
      MetaToolCallResult,
      { readonly outcome: "ask-required" | "not-found" }
    >
  | { readonly outcome: "run"; readonly risk: "R0" | "R1" } => {
  const risk = context.descriptions.get(operation)?.risk;
  if (risk === undefined)
    return { operation, outcome: "not-found", tool: "call" };
  if (risk === "R0" || risk === "R1") return { outcome: "run", risk };
  return { commandId, operation, outcome: "ask-required", risk, tool: "call" };
};
