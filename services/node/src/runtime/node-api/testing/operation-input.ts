import {
  MAIA_PROTOCOL_VERSION,
  nodeApiHttpRequestSchema,
  operationParametersJsonSchemas,
  WEBHOOK_SECRET_ENV_PREFIX,
} from "@maiaos/protocol";

// One input per Node operation that its request schema accepts, generated
// from the operation's published JSON Schema, so a test can send every
// registry operation through a door that parses the request before its gate.
// The value is the first one the schema allows: the first enum member, the
// required properties alone, the shortest string the pattern matches.

type JsonSchema = {
  readonly allOf?: readonly JsonSchema[];
  readonly anyOf?: readonly JsonSchema[];
  readonly const?: unknown;
  readonly enum?: readonly unknown[];
  readonly items?: JsonSchema;
  readonly minimum?: number;
  readonly minItems?: number;
  readonly minLength?: number;
  readonly oneOf?: readonly JsonSchema[];
  readonly pattern?: string;
  readonly properties?: Readonly<Record<string, JsonSchema>>;
  readonly required?: readonly string[];
  readonly type?: readonly string[] | string;
};

/** A piece of a pattern read from `next`: the shortest text it matches. */
type Parsed = { readonly next: number; readonly sample: string };

const isProperty = (escaped: string) => escaped === "p" || escaped === "P";

/** One member of a `[...]` class: its character (none for `\p{...}`) and where the next one starts. */
const classMember = (source: string, index: number) => {
  const character = source[index] ?? "]";
  if (character !== "\\") return { character, next: index + 1 };
  const escaped = source[index + 1] ?? "";
  if (isProperty(escaped))
    return { character: undefined, next: source.indexOf("}", index) + 1 };
  return { character: escaped === "d" ? "0" : escaped, next: index + 2 };
};

/** Past the upper bound of a range such as `a-z`, when one follows. */
const pastRange = (source: string, index: number) =>
  source[index] === "-" && source[index + 1] !== "]"
    ? classMember(source, index + 1).next
    : index;

const classSample = (source: string, index: number, first?: string): Parsed => {
  if (index >= source.length || source[index] === "]")
    return { next: index + 1, sample: first ?? "a" };
  const member = classMember(source, index);
  return classSample(
    source,
    pastRange(source, member.next),
    first ?? member.character,
  );
};

/** A class from the character after `[`; a negated class admits `a`. */
const characterClass = (source: string, index: number): Parsed =>
  source[index] === "^"
    ? { next: classSample(source, index + 1).next, sample: "a" }
    : classSample(source, index);

const DEPTH_CHANGE = new Map([
  ["(", 1],
  [")", -1],
]);

/** Where a group that opened before `index` closes, nested groups and escapes included. */
const groupEnd = (source: string, index: number, depth = 1): number => {
  if (depth === 0 || index >= source.length) return index;
  const character = source[index];
  if (character === "\\") return groupEnd(source, index + 2, depth);
  const change = DEPTH_CHANGE.get(character ?? "") ?? 0;
  return groupEnd(source, index + 1, depth + change);
};

const escapeAtom = (source: string, index: number): Parsed => {
  const escaped = source[index] ?? "";
  if (isProperty(escaped))
    return { next: source.indexOf("}", index) + 1, sample: "a" };
  return { next: index + 1, sample: escaped === "d" ? "1" : escaped };
};

/** The shortest repetition count of the quantifier at `index`, one when none follows. */
const quantifier = (source: string, index: number) => {
  const character = source[index];
  if (character === "*" || character === "?")
    return { least: 0, next: index + 1 };
  if (character === "+") return { least: 1, next: index + 1 };
  if (character !== "{") return { least: 1, next: index };
  const end = source.indexOf("}", index);
  const [least = "1"] = source.slice(index + 1, end).split(",");
  return { least: Number(least), next: end + 1 };
};

/**
 * The shortest string a regular expression of the subset request schemas use
 * matches: literals, classes, escapes, groups with alternatives, lookaheads
 * (skipped) and quantifiers. The first alternative stands for its group.
 */
const alternatives = (source: string, index: number): Parsed => {
  const first = sequence(source, index);
  return source[first.next] === "|"
    ? { next: alternatives(source, first.next + 1).next, sample: first.sample }
    : first;
};

const group = (source: string, index: number): Parsed => {
  if (source.startsWith("?!", index) || source.startsWith("?=", index))
    return { next: groupEnd(source, index), sample: "" };
  const inner = alternatives(
    source,
    source.startsWith("?:", index) ? index + 2 : index,
  );
  return { next: inner.next + 1, sample: inner.sample };
};

const atom = (source: string, index: number): Parsed => {
  const character = source[index] ?? "";
  if (character === "^" || character === "$")
    return { next: index + 1, sample: "" };
  if (character === "[") return characterClass(source, index + 1);
  if (character === "(") return group(source, index + 1);
  if (character === "\\") return escapeAtom(source, index + 1);
  return { next: index + 1, sample: character === "." ? "a" : character };
};

const sequence = (source: string, index: number, sample = ""): Parsed => {
  if (index >= source.length || source[index] === "|" || source[index] === ")")
    return { next: index, sample };
  const piece = atom(source, index);
  const { least, next } = quantifier(source, piece.next);
  return sequence(source, next, sample + piece.sample.repeat(least));
};

const stringSample = (schema: JsonSchema): string => {
  const sample =
    schema.pattern === undefined ? "a" : alternatives(schema.pattern, 0).sample;
  return sample.padEnd(schema.minLength ?? 0, sample.at(-1) ?? "a");
};

const objectSample = (schema: JsonSchema, full: boolean) => {
  const properties = schema.properties ?? {};
  const names = full ? Object.keys(properties) : (schema.required ?? []);
  return Object.fromEntries(
    names.flatMap((name) => {
      const property = properties[name];
      return property === undefined ? [] : [[name, sampleOf(property, full)]];
    }),
  );
};

/** A value of the schema's first type other than `null`; an untyped schema takes an empty object. */
const typedSample = (schema: JsonSchema, full: boolean): unknown => {
  const types = typeof schema.type === "string" ? [schema.type] : schema.type;
  const type = types?.find((name) => name !== "null");
  if (type === "object") return objectSample(schema, full);
  if (type === "array")
    return Array.from({ length: schema.minItems ?? 0 }, () =>
      sampleOf(schema.items ?? {}, full),
    );
  if (type === "string") return stringSample(schema);
  if (type === "integer" || type === "number") return schema.minimum ?? 1;
  if (type === "boolean") return false;
  return type === undefined ? {} : undefined;
};

/** The first value `schema` admits; `full` also fills every optional property. */
const sampleOf = (schema: JsonSchema, full: boolean): unknown => {
  if (schema.const !== undefined) return schema.const;
  if (schema.enum !== undefined) return schema.enum[0];
  const branch = (schema.anyOf ?? schema.oneOf)?.[0];
  if (branch !== undefined) return sampleOf(branch, full);
  if (schema.allOf === undefined) return typedSample(schema, full);
  const { allOf, ...base } = schema;
  return sampleOf(Object.assign({}, base, ...allOf) as JsonSchema, full);
};

const ROUTINE = {
  schedule: { expression: "0 0 1 1 *", timezone: "UTC" },
  template: { executor: "codex-cli", projectId: "A", prompt: "a" },
};
const WEBHOOK = {
  change: {
    kind: "add",
    spec: {
      allowPrivate: false,
      events: ["webhook.test"],
      filters: [],
      secretEnv: `${WEBHOOK_SECRET_ENV_PREFIX}A`,
      url: "https://hooks.invalid/matrix",
    },
  },
};
const MCP_SERVER = {
  change: {
    kind: "add",
    server: {
      name: "matrix",
      transport: { args: [], command: "/usr/bin/true", kind: "stdio" },
    },
  },
};
/** A board claim's lease token, as a claim hands it back: 16 to 128 URL-safe characters. */
const CLAIM = { claimToken: "c".repeat(16) };
const HEX = "a".repeat(64);
/** A path in a folder that does not exist, so an admitted create writes nothing. */
const SNAPSHOT = { path: "/maia-matrix-absent/node.maia-snapshot" };

/**
 * Inputs a schema check holds beyond the JSON Schema (an absolute path, an
 * https URL, one field of two, a digest with its prefix), merged over the
 * generated value. The test fails an entry the generated value parses without.
 */
export const OPERATION_INPUT_PATCHES: ReadonlyMap<
  string,
  Readonly<Record<string, unknown>>
> = new Map<string, Readonly<Record<string, unknown>>>([
  ["approval.respond", { decision: "approve" }],
  ["board.task.assign", { pool: true }],
  ["board.task.claim", { expectedRevision: "1", taskId: "task_01" }],
  ["board.task.complete", CLAIM],
  ["board.task.fail", CLAIM],
  ["board.task.release", CLAIM],
  ["board.task.renew", CLAIM],
  ["board.task.update", { priority: "low" }],
  ["browser.navigate", { url: "https://example.com/" }],
  [
    "connection.gateway.create",
    { apiKeyEnv: "MAIA_GATEWAY_API_KEY", baseUrl: "https://gateway.invalid" },
  ],
  ["editor.open", { sessionId: "session_matrix" }],
  ["execution.command.run", { executable: "/usr/bin/env" }],
  ["execution.relocation.apply", { planDigest: `sha256:${HEX}` }],
  ["execution.worktree.create", { baseRevision: HEX.slice(0, 40) }],
  ["execution.worktree.import", { rootPath: "/tmp/maia-matrix-worktree" }],
  ["execution.worktree.remove.apply", { planDigest: `sha256:${HEX}` }],
  ["inbox.respond", { decision: "approve" }],
  ["mcp.servers.change.confirm", MCP_SERVER],
  ["mcp.servers.change.preview", MCP_SERVER],
  ["node.snapshot.create", SNAPSHOT],
  [
    "node.snapshot.restore.confirm",
    {
      ...SNAPSHOT,
      digest: `sha256:${HEX}`,
      inputDigest: HEX,
      proof: "p".repeat(43),
    },
  ],
  ["node.snapshot.restore.preview", SNAPSHOT],
  ["pr.link", { url: "https://github.com/a/b/pull/1" }],
  ["presentation.session-list.show", { page: { limit: 1, projectId: "A" } }],
  ["project.page.move", { after: "page_b" }],
  ["project.page.show", { slug: "home" }],
  ["reference.resolve", { kind: "project" }],
  ["routine.create.confirm", ROUTINE],
  ["routine.create.preview", ROUTINE],
  ["secret.http", { url: "https://api.invalid/matrix" }],
  ["session.agent-permission.confirm", { operationIds: ["session.list"] }],
  ["session.agent-permission.preview", { operationIds: ["session.list"] }],
  [
    "session.spawn.record",
    { childSessionId: "session_child", outcome: "linked" },
  ],
  ["terminal.input.write", { bytesBase64: "YQ==" }],
  ["webhooks.change.confirm", WEBHOOK],
  ["webhooks.change.preview", WEBHOOK],
]);

export type OperationRequest = {
  readonly method: string;
  readonly parameters: Readonly<Record<string, unknown>>;
};

/** The request envelope a Node API listener parses, around one operation's input. */
export const requestEnvelope = (
  messageId: string,
  request: OperationRequest,
) => ({
  kind: "request",
  messageId,
  payload: request,
  protocolVersion: MAIA_PROTOCOL_VERSION,
});

/** Whether the listener accepts the request as it arrives: JSON drops each undefined field. */
const parses = (request: OperationRequest) =>
  nodeApiHttpRequestSchema.safeParse(
    JSON.parse(JSON.stringify(requestEnvelope("request_matrix", request))),
  ).success;

/** The generated input, its fuller variant, then each patched over the patch's operation. */
const inputOf = (method: string, schema: JsonSchema) => {
  const candidates = [false, true].map((full) => ({
    method,
    parameters: sampleOf(schema, full) as Readonly<Record<string, unknown>>,
  }));
  const patch = OPERATION_INPUT_PATCHES.get(method);
  const generated = candidates.find(parses);
  const patched = candidates
    .map(({ parameters }) => ({
      method,
      parameters: { ...parameters, ...patch },
    }))
    .find(parses);
  return {
    input: generated ?? patched,
    stalePatch: generated !== undefined && patch !== undefined,
  };
};

/**
 * Every Node operation and the input a test sends it. `unparsed` names each
 * operation no candidate fits, and `stalePatches` each patch the generated
 * value parses without.
 */
export const operationInputs = () => {
  const found = Object.entries(
    operationParametersJsonSchemas() as Readonly<Record<string, JsonSchema>>,
  ).map(([method, schema]) => ({ method, ...inputOf(method, schema) }));
  return {
    inputs: new Map(
      found.flatMap(({ input, method }) =>
        input === undefined ? [] : [[method, input] as const],
      ),
    ),
    stalePatches: found
      .filter(({ stalePatch }) => stalePatch)
      .map(({ method }) => method),
    unparsed: found
      .filter(({ input }) => input === undefined)
      .map(({ method }) => method),
  };
};
