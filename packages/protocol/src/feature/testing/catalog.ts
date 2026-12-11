import * as JsonSchema from "effect/JsonSchema";
import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";

import { requestParametersEffectSchemas } from "../../coordinator-tool/effect-schema.js";
import { protocolErrorEffectSchema } from "../../envelope/effect-schema.js";
import { localNodeSuccessResultEffectSchema } from "../../local-node/effect-schema.js";
import type { MaiaFeatureOperationDescriptor } from "../descriptor/index.js";
import { MAIA_FEATURE_REGISTRY } from "../registry.js";

/**
 * The registry as the catalog lock (`scripts/quality/catalog-lock.mjs`)
 * records it: each operation's risk, scope, surfaces and the JSON Schema of
 * its input, output and error, exported as the strict wire decoders read
 * them: `null` branches and all.
 *
 * JSON Schema cannot express a custom filter or a declaration, and the
 * exporter drops both without an error. So the lock lists the label of each
 * under `OPAQUE_KEY` on the schema node it constrains, and fails on any
 * change to such a list: the predicate behind a label stays out of sight,
 * but its label does not. A label whose node the export lacks stays on the
 * deepest node it reaches, after the JSON Pointer of the rest of its path
 * (`/items: a bounded line`).
 */
export const OPAQUE_KEY = "x-maia-opaque";

/** A JSON Schema the exporter wrote, or why the lock cannot compare it. */
export type CatalogSchema =
  | { readonly failure: string }
  | { readonly schema: Readonly<Record<string, unknown>> };

export type CatalogOperation = {
  readonly domain: string;
  readonly error: CatalogSchema;
  readonly id: string;
  readonly input: CatalogSchema;
  readonly output: CatalogSchema;
  readonly risk: MaiaFeatureOperationDescriptor["policy"]["risk"];
  readonly scope: readonly string[];
  readonly surfaces: readonly string[];
};

/** A constraint the exporter cannot write, at its JSON Schema path. */
type Opaque = { readonly label: string; readonly path: readonly string[] };

type JsonNode = Record<string, unknown>;

/** Operations that answer with another operation's result, as the SDK decodes it. */
const RESULT_ALIASES: ReadonlyMap<string, string> = new Map([
  ["voice.managed-turn.confirm", "turn.send"],
]);

const labelOf = (annotations: unknown, kind: string): string => {
  const label =
    typeof annotations === "object" && annotations !== null
      ? (Reflect.get(annotations, "expected") ??
        Reflect.get(annotations, "description"))
      : undefined;
  return typeof label === "string" ? label : `an unnamed ${kind}`;
};

const exports = (annotations: unknown): boolean =>
  typeof annotations === "object" &&
  annotations !== null &&
  "toJsonSchema" in annotations;

const opaqueChecks = (
  checks: readonly SchemaAST.Check<unknown>[] | undefined,
  path: readonly string[],
): readonly Opaque[] =>
  (checks ?? []).flatMap((check) => {
    if (exports(check.annotations)) return [];
    if (check._tag === "FilterGroup") return opaqueChecks(check.checks, path);
    return [{ label: labelOf(check.annotations, "filter"), path }];
  });

type Step = readonly [SchemaAST.AST, readonly string[]];

/** The items of an array or tuple, as draft-07 numbers them. */
const itemsOf = (ast: SchemaAST.Arrays): readonly Step[] => [
  ...ast.elements.map((item, index): Step => [item, ["items", String(index)]]),
  ...ast.rest.map((item): Step => [
    item,
    [ast.elements.length === 0 ? "items" : "additionalItems"],
  ]),
];

/** The schema nodes directly under a node, each with its JSON Schema path. */
const ownChildrenOf = (ast: SchemaAST.AST): readonly Step[] => {
  if (SchemaAST.isObjects(ast))
    return [
      ...ast.propertySignatures.map(({ name, type }): Step => [
        type,
        ["properties", String(name)],
      ]),
      ...ast.indexSignatures.map(({ type }): Step => [
        type,
        ["additionalProperties"],
      ]),
    ];
  if (SchemaAST.isArrays(ast)) return itemsOf(ast);
  if (SchemaAST.isUnion(ast))
    return ast.types.map((member, index): Step => [
      member,
      ["anyOf", String(index)],
    ]);
  if (SchemaAST.isDeclaration(ast))
    return ast.typeParameters.map((parameter): Step => [parameter, []]);
  return SchemaAST.isSuspend(ast) ? [[ast.thunk(), []]] : [];
};

/** The nodes directly under a node, its encoded side included. */
const childrenOf = (ast: SchemaAST.AST): readonly Step[] => [
  ...ownChildrenOf(ast),
  ...(ast.encoding ?? []).map(({ to }): Step => [to, []]),
];

/** Every constraint under a node that the exporter cannot write. */
export const opaqueConstraints = (
  ast: SchemaAST.AST,
  path: readonly string[] = [],
  seen: ReadonlySet<SchemaAST.AST> = new Set(),
): readonly Opaque[] => {
  if (seen.has(ast)) return [];
  const visited = new Set([...seen, ast]);
  return [
    ...opaqueChecks(ast.checks, path),
    ...(SchemaAST.isDeclaration(ast) && !exports(ast.annotations)
      ? [{ label: labelOf(ast.annotations, "declaration"), path }]
      : []),
    ...childrenOf(ast).flatMap(([node, step]) =>
      opaqueConstraints(node, [...path, ...step], visited),
    ),
  ];
};

const isNode = (value: unknown): value is JsonNode =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A node's own child under `container` and `key`, never an inherited one. */
const childOf = (node: JsonNode, container: string, key: string): unknown => {
  const children = node[container];
  return typeof children === "object" &&
    children !== null &&
    Object.hasOwn(children, key)
    ? Reflect.get(children, key)
    : undefined;
};

/**
 * The deepest node a path reaches, and the steps it could not take. The
 * walk skips a union the export collapsed (an optional field's `undefined`
 * member).
 * Where the export numbers or nests union members unlike the schema, the
 * member the rest of the path fully reaches wins.
 */
const reach = (
  node: JsonNode,
  path: readonly string[],
): readonly [JsonNode, readonly string[]] => {
  const [head, key = "", ...rest] = path;
  if (head === undefined) return [node, path];
  const members = Array.isArray(node.anyOf) ? node.anyOf.filter(isNode) : [];
  if (head === "anyOf" && members.length === 0) return reach(node, rest);
  const keyed =
    head === "anyOf" ||
    head === "properties" ||
    (head === "items" && Array.isArray(node.items));
  const child = keyed ? childOf(node, head, key) : node[head];
  const deepest = isNode(child)
    ? reach(child, keyed ? rest : path.slice(1))
    : ([node, path] as const);
  if (deepest[1].length === 0 || members.length === 0) return deepest;
  const within = head === "anyOf" ? rest : path;
  return (
    members
      .map((member) => reach(member, within))
      .find(([, left]) => left.length === 0) ?? deepest
  );
};

/** A copy of an exported schema with each opaque label on its node. */
const withOpaque = (written: JsonNode, opaque: readonly Opaque[]): JsonNode => {
  const copy: unknown = JSON.parse(JSON.stringify(written));
  if (!isNode(copy)) return written;
  opaque.forEach(({ label, path }) => {
    const [node, left] = reach(copy, path);
    const pointer = left.map((token) => `/${encodeURIComponent(token)}`);
    const placed = node[OPAQUE_KEY];
    node[OPAQUE_KEY] = [
      ...(Array.isArray(placed) ? placed : []),
      left.length === 0 ? label : `${pointer.join("")}: ${label}`,
    ].toSorted();
  });
  return copy;
};

/**
 * The draft-07 JSON Schema of a strict decoder with its opaque constraints,
 * or why the lock cannot compare it: the exporter failed, wrote no object,
 * or wrote a `$ref` into a document the lock does not keep.
 */
export const catalogSchemaOf = (schema: Schema.Top): CatalogSchema => {
  try {
    const document = JsonSchema.toDocumentDraft07(
      Schema.toJsonSchemaDocument(schema, { onExcessProperty: "error" }),
    );
    const written: unknown = document.schema;
    if (!isNode(written)) return { failure: "it is not an object schema" };
    if (
      Object.keys(document.definitions).length > 0 ||
      JSON.stringify(written).includes('"$ref"')
    )
      return { failure: "it holds a $ref, which the lock cannot compare" };
    return { schema: withOpaque(written, opaqueConstraints(schema.ast)) };
  } catch (error) {
    return { failure: error instanceof Error ? error.message : String(error) };
  }
};

const methodsOf = (ast: SchemaAST.AST): readonly unknown[] => {
  if (SchemaAST.isLiteral(ast)) return [ast.literal];
  return SchemaAST.isUnion(ast) ? ast.types.flatMap(methodsOf) : [];
};

/** Each success result member with the methods its `method` field names. */
const resultMembers = (
  ast: SchemaAST.AST,
): readonly (readonly [unknown, SchemaAST.AST])[] => {
  if (SchemaAST.isUnion(ast)) return ast.types.flatMap(resultMembers);
  if (!SchemaAST.isObjects(ast)) return [];
  return ast.propertySignatures
    .filter(({ name }) => name === "method")
    .flatMap(({ type }) =>
      methodsOf(type).map((method) => [method, ast] as const),
    );
};

/** The success result an operation answers with, by its `method`. */
export const outputOf = (
  method: string,
  members: readonly (readonly [unknown, SchemaAST.AST])[],
): CatalogSchema => {
  const answered = RESULT_ALIASES.get(method) ?? method;
  if (answered !== method && members.some(([name]) => name === method))
    return {
      failure: "a success result names the method, so its alias is stale",
    };
  const schemas = members
    .filter(([name]) => name === answered)
    .map(([, ast]) => Schema.make<Schema.Top>(ast));
  const [only] = schemas;
  if (only === undefined)
    return { failure: "no success result names the method" };
  return catalogSchemaOf(schemas.length === 1 ? only : Schema.Union(schemas));
};

/** Who may call it besides the local operator, as the Node's pairing roles read the registry. */
const scopeOf = ({
  policy,
  projections,
}: MaiaFeatureOperationDescriptor): readonly string[] => [
  ...(projections.loopbackOnly === true ? ["loopback-only"] : []),
  ...(projections.paired ? ["paired-operator"] : []),
  ...(projections.paired &&
  policy.risk === "read" &&
  projections.operatorOnly !== true
    ? ["paired-reader"]
    : []),
];

/** The projections that expose it. */
const surfacesOf = ({
  projections,
  sdk,
}: MaiaFeatureOperationDescriptor): readonly string[] =>
  [
    ["agent", projections.agent.access === "eligible"],
    ["cli", projections.cli],
    ["coordinator", projections.coordinator !== false],
    ["desktop", projections.desktop !== false],
    ["mobile", projections.mobile !== false],
    ["sdk", sdk !== false],
    ["session", projections.session !== undefined],
    ["voice", projections.voice !== false],
  ]
    .filter(([, exposed]) => exposed === true)
    .map(([surface]) => String(surface));

/** Every registry operation, in registry order. */
export const catalogOperations = (): readonly CatalogOperation[] => {
  const requests = requestParametersEffectSchemas();
  const members = resultMembers(localNodeSuccessResultEffectSchema.ast);
  const error = catalogSchemaOf(protocolErrorEffectSchema);
  return MAIA_FEATURE_REGISTRY.flatMap(({ id, operations }) =>
    operations.map((operation: MaiaFeatureOperationDescriptor) => {
      const request = requests.get(operation.method);
      return {
        domain: id,
        error,
        id: operation.method,
        input:
          request === undefined
            ? { failure: "no request schema names the method" }
            : catalogSchemaOf(request),
        output: outputOf(operation.method, members),
        risk: operation.policy.risk,
        scope: scopeOf(operation),
        surfaces: surfacesOf(operation),
      };
    }),
  );
};
