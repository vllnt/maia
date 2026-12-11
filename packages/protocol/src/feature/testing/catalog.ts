import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";

import { requestParametersEffectSchemas } from "../../coordinator-tool/effect-schema.js";
import { protocolErrorEffectSchema } from "../../envelope/effect-schema.js";
import { localNodeSuccessResultEffectSchema } from "../../local-node/effect-schema.js";
import { inputSchemaFor } from "../../runtime-schema/effect-schema.js";
import type { MaiaFeatureOperationDescriptor } from "../descriptor/index.js";
import { MAIA_FEATURE_REGISTRY } from "../registry.js";

/**
 * The registry as the catalog lock (`scripts/quality/catalog-lock.mjs`)
 * records it: each operation's risk, scope, surfaces and the JSON Schema of
 * its input, output and error, from the protocol's own exporter.
 *
 * JSON Schema cannot express a custom filter or a declaration, and the
 * exporter drops both without an error. So each exported schema lists them
 * under `OPAQUE_KEY` as `path: expected` (`.field`, `[]` for an item, `{}`
 * for a record value), and the lock fails on any change to that list: the
 * predicate behind a label stays out of sight, but its label does not.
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
  path: string,
): readonly string[] =>
  (checks ?? []).flatMap((check) => {
    if (exports(check.annotations)) return [];
    if (check._tag === "FilterGroup") return opaqueChecks(check.checks, path);
    return [`${path}: ${labelOf(check.annotations, "filter")}`];
  });

/** The nodes directly under a node, each with the path step that reaches it. */
const childrenOf = (
  ast: SchemaAST.AST,
): readonly (readonly [SchemaAST.AST, string])[] => {
  const encoded = (ast.encoding ?? []).map(({ to }) => [to, ""] as const);
  if (SchemaAST.isObjects(ast))
    return [
      ...ast.propertySignatures.map(
        ({ name, type }) => [type, `.${String(name)}`] as const,
      ),
      ...ast.indexSignatures.map(({ type }) => [type, "{}"] as const),
      ...encoded,
    ];
  if (SchemaAST.isArrays(ast))
    return [
      ...[...ast.elements, ...ast.rest].map((item) => [item, "[]"] as const),
      ...encoded,
    ];
  if (SchemaAST.isUnion(ast))
    return [...ast.types.map((member) => [member, ""] as const), ...encoded];
  if (SchemaAST.isDeclaration(ast))
    return [
      ...ast.typeParameters.map((parameter) => [parameter, ""] as const),
      ...encoded,
    ];
  if (SchemaAST.isSuspend(ast)) return [[ast.thunk(), ""], ...encoded];
  return encoded;
};

/** Every constraint under a node that the exporter cannot write. */
export const opaqueConstraints = (
  ast: SchemaAST.AST,
  path = "",
  seen: ReadonlySet<SchemaAST.AST> = new Set(),
): readonly string[] => {
  if (seen.has(ast)) return [];
  const visited = new Set([...seen, ast]);
  return [
    ...opaqueChecks(ast.checks, path),
    ...(SchemaAST.isDeclaration(ast) && !exports(ast.annotations)
      ? [`${path}: ${labelOf(ast.annotations, "declaration")}`]
      : []),
    ...childrenOf(ast).flatMap(([node, step]) =>
      opaqueConstraints(node, `${path}${step}`, visited),
    ),
  ];
};

/**
 * The exporter's schema with its opaque constraints, or why the lock cannot
 * compare it: the exporter failed, or wrote a `$ref` into a document the
 * lock does not keep.
 */
export const catalogSchemaOf = (schema: Schema.Top): CatalogSchema => {
  try {
    const written = inputSchemaFor(schema);
    if (JSON.stringify(written).includes('"$ref"'))
      return { failure: "it holds a $ref, which the lock cannot compare" };
    const opaque = opaqueConstraints(schema.ast).toSorted();
    return {
      schema:
        opaque.length === 0 ? written : { ...written, [OPAQUE_KEY]: opaque },
    };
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

const outputOf = (
  method: string,
  members: readonly (readonly [unknown, SchemaAST.AST])[],
): CatalogSchema => {
  const answered = RESULT_ALIASES.get(method) ?? method;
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
