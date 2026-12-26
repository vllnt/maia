import * as JsonSchema from "effect/JsonSchema";
import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";

import { requestParametersEffectSchemas } from "../../coordinator-tool/effect-schema.js";
import { protocolErrorEffectSchema } from "../../envelope/effect-schema.js";
import { localNodeSuccessResultEffectSchema } from "../../local-node/effect-schema.js";
import type { MaiaFeatureOperationDescriptor } from "../descriptor/index.js";
import { MAIA_FEATURE_REGISTRY } from "../registry.js";

/**
 * The registry as the catalog lock (`scripts/quality/arch/catalog-lock.mjs`)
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

type JsonNode = Record<string, unknown>;

/**
 * Where a schema node's labels go: the exported node, the path below it
 * that the export lacks (empty when it has the node), and, for a union
 * member the export flattened into its parent, that member's branches.
 */
type Target = {
  readonly branches?: readonly unknown[];
  readonly node: JsonNode;
  readonly rest: readonly string[];
};

type Child = readonly [SchemaAST.AST, Target];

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

const checkLabels = (
  checks: readonly SchemaAST.Check<unknown>[] | undefined,
): readonly string[] =>
  (checks ?? []).flatMap((check) => {
    if (exports(check.annotations)) return [];
    if (check._tag === "FilterGroup") return checkLabels(check.checks);
    return [labelOf(check.annotations, "filter")];
  });

/** The labels of the constraints on a node the exporter cannot write. */
const ownLabels = (ast: SchemaAST.AST): readonly string[] => [
  ...checkLabels(ast.checks),
  ...(SchemaAST.isDeclaration(ast) && !exports(ast.annotations)
    ? [labelOf(ast.annotations, "declaration")]
    : []),
];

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

/** The target of a child: its exported node, or the parent's node and path. */
const below = (target: Target, steps: readonly string[], child?: unknown) =>
  target.rest.length === 0 && isNode(child)
    ? { node: child, rest: [] }
    : { node: target.node, rest: [...target.rest, ...steps] };

const isList = (value: unknown): value is readonly unknown[] =>
  Array.isArray(value);

/** JSON text with sorted keys and without labels, to compare exports. */
const plainText = (value: unknown): string =>
  JSON.stringify(value, (key, nested: unknown) =>
    isNode(nested)
      ? Object.fromEntries(
          Object.keys(nested)
            .filter((name) => name !== OPAQUE_KEY)
            .toSorted()
            .map((name) => [name, nested[name]]),
        )
      : nested,
  );

const draftOf = (schema: Schema.Top): unknown =>
  JsonSchema.toDocumentDraft07(
    Schema.toJsonSchemaDocument(schema, { onExcessProperty: "error" }),
  ).schema;

/**
 * The branches a union member adds to its parent's `anyOf`: every branch
 * of a member that exports as a bare `anyOf` (a nested union, a number with
 * its non-finite strings), else the member itself.
 */
const branchesOf = (member: SchemaAST.AST): readonly unknown[] | undefined => {
  try {
    const written = draftOf(Schema.make<Schema.Top>(member));
    const anyOf: unknown =
      isNode(written) && Object.keys(written).length === 1
        ? written.anyOf
        : undefined;
    return isList(anyOf) ? anyOf : [written];
  } catch {
    return undefined;
  }
};

/** The `anyOf` slots of each member, when every member matches its own. */
const spansOf = (
  members: readonly SchemaAST.AST[],
  slots: readonly unknown[],
): readonly (readonly unknown[])[] | undefined => {
  const branches = members.map(branchesOf);
  const starts = branches.map((_, index) =>
    branches.slice(0, index).reduce((sum, own) => sum + (own?.length ?? 0), 0),
  );
  const spans = branches.map((own, index) =>
    slots.slice(starts[index], (starts[index] ?? 0) + (own?.length ?? 0)),
  );
  const matches = branches.every(
    (own, index) =>
      own !== undefined && plainText(spans[index]) === plainText(own),
  );
  const total = branches.reduce((sum, own) => sum + (own?.length ?? 0), 0);
  return matches && total === slots.length ? spans : undefined;
};

/**
 * Each union member with its target: the `anyOf` slot it exported, or for
 * a flattened member its branches. A union the export does not match
 * member by member keeps each member's index in the path, so a label
 * cannot move between members unseen.
 */
const membersOf = (ast: SchemaAST.Union, target: Target): readonly Child[] => {
  const slots =
    target.branches ??
    (target.rest.length === 0 && Array.isArray(target.node.anyOf)
      ? target.node.anyOf
      : undefined);
  const spans = slots === undefined ? undefined : spansOf(ast.types, slots);
  return ast.types.map((member, index): Child => {
    const span = spans?.[index];
    const steps = ["anyOf", String(index)];
    if (span === undefined) return [member, below(target, steps)];
    const [only] = span;
    if (span.length === 1 && isNode(only))
      return [member, { node: only, rest: [] }];
    return [
      member,
      { branches: span, node: target.node, rest: [...target.rest, ...steps] },
    ];
  });
};

/** The items of an array or tuple, as draft-07 writes them. */
const itemsOf = (ast: SchemaAST.Arrays, target: Target): readonly Child[] => {
  const { additionalItems, items } = target.node;
  return [
    ...ast.elements.map((item, index): Child => [
      item,
      below(
        target,
        ["items", String(index)],
        Array.isArray(items) ? items[index] : undefined,
      ),
    ]),
    ...ast.rest.map((item): Child =>
      ast.elements.length === 0
        ? [item, below(target, ["items"], items)]
        : [item, below(target, ["additionalItems"], additionalItems)],
    ),
  ];
};

/** The fields, keys and values of an object, as draft-07 writes them. */
const fieldsOf = (ast: SchemaAST.Objects, target: Target): readonly Child[] => [
  ...ast.propertySignatures.map(({ name, type }): Child => [
    type,
    below(
      target,
      ["properties", String(name)],
      childOf(target.node, "properties", String(name)),
    ),
  ]),
  ...ast.indexSignatures.flatMap(({ parameter, type }): readonly Child[] => [
    [parameter, below(target, ["propertyNames"], target.node.propertyNames)],
    [
      type,
      below(target, ["additionalProperties"], target.node.additionalProperties),
    ],
  ]),
];

/** The schema nodes directly under a node, each with its target. */
const childrenOf = (ast: SchemaAST.AST, target: Target): readonly Child[] => {
  const encoded = (ast.encoding ?? []).map(({ to }): Child => [to, target]);
  if (SchemaAST.isObjects(ast)) return [...fieldsOf(ast, target), ...encoded];
  if (SchemaAST.isArrays(ast)) return [...itemsOf(ast, target), ...encoded];
  if (SchemaAST.isUnion(ast)) return [...membersOf(ast, target), ...encoded];
  if (SchemaAST.isDeclaration(ast))
    return [
      ...ast.typeParameters.map((parameter): Child => [parameter, target]),
      ...encoded,
    ];
  if (SchemaAST.isSuspend(ast)) return [[ast.thunk(), target], ...encoded];
  return encoded;
};

const attach = ({ node, rest }: Target, label: string): void => {
  const pointer = rest.map((token) => `/${encodeURIComponent(token)}`).join("");
  const placed = node[OPAQUE_KEY];
  node[OPAQUE_KEY] = [
    ...(Array.isArray(placed) ? placed : []),
    rest.length === 0 ? label : `${pointer}: ${label}`,
  ].toSorted();
};

/** Puts each label under a node on the exported node it constrains. */
const placeLabels = (
  ast: SchemaAST.AST,
  target: Target,
  seen: ReadonlySet<SchemaAST.AST>,
): void => {
  if (seen.has(ast)) return;
  const visited = new Set([...seen, ast]);
  ownLabels(ast).forEach((label) => {
    attach(target, label);
  });
  childrenOf(ast, target).forEach(([child, place]) => {
    placeLabels(child, place, visited);
  });
};

/** A copy of an exported schema with each opaque label on its node. */
export const withOpaque = (written: JsonNode, ast: SchemaAST.AST): JsonNode => {
  const copy: unknown = JSON.parse(JSON.stringify(written));
  if (!isNode(copy)) return written;
  placeLabels(ast, { node: copy, rest: [] }, new Set());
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
    return { schema: withOpaque(written, schema.ast) };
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
