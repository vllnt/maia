/**
 * Strict-decode audit: every operation in the Node API registry refuses an
 * unknown property anywhere a strict object sits in its request.
 *
 * Each operation gets one valid request, derived from its own Effect Schema
 * (or, where the generator cannot meet a cross-field rule, a hand-written
 * fixture). The audit then adds one unknown key at a time to every object the
 * schema declares strict, top level and nested, and decodes it through the
 * public runtime schema the Node uses. A red run lists every operation and
 * path at once.
 */
import { Arbitrary, Effect, Result, Schema, SchemaAST } from "effect";
import type * as SchemaIssue from "effect/SchemaIssue";
import { describe, expect, it } from "vitest";

import { MAIA_PROTOCOL_VERSION } from "../envelope/index.js";
import { eventsWatchSubscribeEffectSchema } from "../event-stream/effect-schema.js";
import { eventsWatchSubscribeSchema } from "../event-stream/index.js";
import {
  PRESENTATION_CATALOG_DIGEST,
  PRESENTATION_CATALOG_VERSION,
} from "../presentation/index.js";
import type { RuntimeSchemaResult } from "../runtime-schema/index.js";
import { sessionAttachSubscribeEffectSchema } from "../session-stream/effect-schema.js";
import { sessionAttachSubscribeSchema } from "../session-stream/index.js";

import {
  localNodeRequestEnvelopeEffectSchema,
  localNodeRequestPayloadEffectSchema,
  nodeApiObservationSubscribeEffectSchema,
} from "./effect-schema.js";
import {
  NODE_API_HTTP_OPERATION_IDS,
  NODE_API_OPERATION_REGISTRY,
  nodeApiHttpRequestSchema,
  nodeApiObservationSubscribeSchema,
} from "./index.js";

/** The unknown key the audit adds; no schema declares it. */
const EXCESS_KEY = "strictDecodeProbe";

type Path = readonly (number | string)[];

/**
 * Request parameters the schema-derived generator cannot produce: a
 * cross-field rule (one key of a pair, a scope that must match), a
 * pattern with a lookahead, or a declared exact-empty object. Copied from the
 * owning scope's contract tests.
 */
const sha = `sha256:${"a".repeat(64)}`;
const remoteInstall = {
  commandId: "command_01",
  host: "node-a",
  keep: 3,
  name: "vps",
  nodeRuntime: "/opt/node/bin/node",
  profile: "default",
  release: "/srv/stage/maia-node.release.json",
  root: "~/.maia",
};
const FIXTURE_PARAMETERS: Readonly<Record<string, unknown>> = {
  "browser.navigate": { commandId: "c1", url: "https://example.com/" },
  "connection.gateway.create": {
    apiKeyEnv: "MAIA_GATEWAY_API_KEY",
    baseUrl: "https://gateway.example.com",
    commandId: "command_gw",
    name: "gateway",
  },
  "execution.relocation.apply": {
    commandId: "command_relocation",
    expectedFencingEpoch: "1",
    expectedPlacementRevision: "1",
    expectedSessionRevision: "1",
    planDigest: sha,
    planId: "plan_relocation",
    sessionId: "session_01",
  },
  "execution.worktree.create": {
    baseRevision: "a".repeat(40),
    commandId: "command_create",
    expectedProjectRevision: "1",
    kind: "git-worktree",
    projectId: "project_worktree",
    repositoryId: "repository_worktree",
  },
  "execution.worktree.remove.apply": {
    commandId: "command_remove",
    expectedWorkspaceRevision: "1",
    planDigest: sha,
    planId: "plan_worktree",
    workspaceId: "workspace_worktree",
  },
  "node.remote.install.confirm": {
    ...remoteInstall,
    inputDigest: sha,
    planDigest: sha,
    proof: "p".repeat(43),
  },
  "node.remote.install.preview": remoteInstall,
  "presentation.session-list.show": {
    catalogDigest: PRESENTATION_CATALOG_DIGEST,
    catalogVersion: PRESENTATION_CATALOG_VERSION,
    generation: 1,
    page: { afterCursor: "0", limit: 20, projectId: "project_one" },
    target: {
      containerId: "container_one",
      containerRevision: "2",
      membershipCursor: "cursor_membership",
      projectId: "project_one",
      projectRevision: "3",
    },
    viewId: "view_sessions",
  },
  "voice.orchestrator.context.show": {},
};

/**
 * Measured exceptions: `<operation> <path>` → why that object accepts, or
 * refuses through another rule, an unknown key. Empty: every strict object
 * in every request refuses an unknown key with an unexpected-key issue.
 */
const ACCEPTS_EXCESS: Readonly<Record<string, string>> = {};

/** The members a value may take: unions flattened, recursion resolved. */
const members = (asts: readonly SchemaAST.AST[]): SchemaAST.AST[] =>
  asts.flatMap((ast) => {
    if (SchemaAST.isUnion(ast)) return members(ast.types);
    if (SchemaAST.isSuspend(ast)) return members([ast.thunk()]);
    return [ast];
  });

/**
 * A closed empty object: `Schema.Record(Schema.String, Schema.Never)` or a
 * declared exact-empty object, the encodings the protocol rules require in
 * place of `Schema.Struct({})`. It refuses every key through its own rule,
 * so an unknown key fails as an invalid value, not an unexpected key.
 */
const closesEmpty = (ast: SchemaAST.AST): boolean =>
  SchemaAST.isDeclaration(ast) ||
  (SchemaAST.isObjects(ast) &&
    ast.propertySignatures.length === 0 &&
    ast.indexSignatures.length > 0 &&
    ast.indexSignatures.every(({ type }) => SchemaAST.isNever(type)));

/** A node that admits an object without naming its keys. */
const opensObject = (ast: SchemaAST.AST): boolean =>
  SchemaAST.isDeclaration(ast) ||
  SchemaAST.isUnknown(ast) ||
  SchemaAST.isAny(ast) ||
  SchemaAST.isObjectKeyword(ast) ||
  (SchemaAST.isObjects(ast) && ast.indexSignatures.length > 0);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A node an object value could match. */
const isRecordAccepting = (ast: SchemaAST.AST): boolean =>
  SchemaAST.isObjects(ast) || opensObject(ast);

/** Whether every literal key of `object` holds the same literal in `value`. */
const discriminatedBy = (
  object: SchemaAST.Objects,
  value: Record<string, unknown>,
): boolean =>
  object.propertySignatures.every(
    ({ name, type }) =>
      !SchemaAST.isLiteral(type) || value[String(name)] === type.literal,
  );

type ClosedObject = {
  /** A closed empty object, which refuses a key as an invalid value. */
  readonly empty: boolean;
  readonly path: Path;
};

/** Every object in `value` the schema closes to unknown keys. */
const closedObjects = (
  asts: readonly SchemaAST.AST[],
  value: unknown,
  path: Path = [],
): ClosedObject[] => {
  const nodes = members(asts);
  if (Array.isArray(value)) {
    const arrays = nodes.filter(SchemaAST.isArrays);
    return value.flatMap((item: unknown, index) =>
      closedObjects(
        arrays.flatMap((array) => array.elements[index] ?? array.rest[0] ?? []),
        item,
        [...path, index],
      ),
    );
  }
  if (!isRecord(value)) return [];
  const objects = nodes
    .filter(SchemaAST.isObjects)
    .filter((object) => discriminatedBy(object, value));
  const empty =
    Object.keys(value).length === 0 &&
    nodes.some(closesEmpty) &&
    nodes.filter(isRecordAccepting).every(closesEmpty);
  const strict = objects.length > 0 && !nodes.some(opensObject);
  return [
    ...(strict || empty ? [{ empty, path }] : []),
    ...Object.entries(value).flatMap(([key, child]) =>
      closedObjects(
        objects.flatMap((object) =>
          object.propertySignatures
            .filter((signature) => signature.name === key)
            .map((signature) => signature.type),
        ),
        child,
        [...path, key],
      ),
    ),
  ];
};

const withExcess = (value: unknown, path: Path): unknown => {
  const [head, ...rest] = path;
  if (head === undefined) {
    return { ...(value as Record<string, unknown>), [EXCESS_KEY]: true };
  }
  if (Array.isArray(value)) {
    return value.map((item: unknown, index) =>
      index === head ? withExcess(item, rest) : item,
    );
  }
  const record = value as Record<string, unknown>;
  return { ...record, [head]: withExcess(record[head], rest) };
};

/** Whether the issue tree holds an unexpected-key issue for the probe. */
const namesProbe = (issue: SchemaIssue.Issue, path: Path = []): boolean => {
  switch (issue._tag) {
    case "UnexpectedKey":
      return path.at(-1) === EXCESS_KEY;
    case "Pointer":
      return namesProbe(issue.issue, [...path, ...issue.path.map(String)]);
    case "AnyOf":
    case "Composite":
      return issue.issues.some((member) => namesProbe(member, path));
    case "Encoding":
    case "Filter":
      return namesProbe(issue.issue, path);
    case "Forbidden":
    case "InvalidType":
    case "InvalidValue":
    case "MissingKey":
    case "OneOf":
      return false;
  }
};

type Probe = {
  readonly ast: SchemaAST.AST;
  readonly decode: (input: unknown) => RuntimeSchemaResult<unknown>;
  /** The operation's own input object, always probed. */
  readonly inputPath: Path;
  readonly operationId: string;
  readonly request: unknown;
};

const methodOf = (ast: SchemaAST.AST): string | undefined => {
  if (!SchemaAST.isObjects(ast)) return undefined;
  const method = ast.propertySignatures.find(
    (signature) => signature.name === "method",
  )?.type;
  return method !== undefined && SchemaAST.isLiteral(method)
    ? String(method.literal)
    : undefined;
};

/** One encoded value of `ast`, from a fixed seed. */
const sample = (ast: SchemaAST.AST): Result.Result<unknown, unknown> => {
  const schema = Schema.make<Schema.Codec<unknown, unknown>>(ast);
  return Effect.runSync(
    Effect.result(
      Arbitrary.sampleEffect(Arbitrary.schema(schema), {
        count: 1,
        maxDiscards: 20_000,
        seed: 1,
      }).pipe(
        Effect.flatMap(([value]) => Schema.encodeUnknownEffect(schema)(value)),
      ),
    ),
  );
};

const httpProbes = (): Probe[] =>
  members([localNodeRequestPayloadEffectSchema.ast]).map((ast) => {
    const operationId = methodOf(ast) ?? "<payload without a method literal>";
    const fixture = FIXTURE_PARAMETERS[operationId];
    const payload =
      fixture === undefined
        ? Result.getOrUndefined(sample(ast))
        : { method: operationId, parameters: fixture };
    return {
      ast: localNodeRequestEnvelopeEffectSchema.ast,
      decode: (input) => nodeApiHttpRequestSchema.safeParse(input),
      inputPath: ["payload", "parameters"],
      operationId,
      request:
        payload === undefined
          ? undefined
          : {
              kind: "request",
              messageId: "message_strict_decode",
              payload,
              protocolVersion: MAIA_PROTOCOL_VERSION,
            },
    };
  });

const streamProbe = (
  operationId: string,
  effectSchema: { readonly ast: SchemaAST.AST },
  decode: (input: unknown) => RuntimeSchemaResult<unknown>,
): Probe => ({
  ast: effectSchema.ast,
  decode,
  inputPath: ["parameters"],
  operationId,
  request: Result.getOrUndefined(sample(effectSchema.ast)),
});

const probes: readonly Probe[] = [
  ...httpProbes(),
  streamProbe("events.watch", eventsWatchSubscribeEffectSchema, (input) =>
    eventsWatchSubscribeSchema.safeParse(input),
  ),
  streamProbe(
    "observe.events",
    nodeApiObservationSubscribeEffectSchema,
    (input) => nodeApiObservationSubscribeSchema.safeParse(input),
  ),
  streamProbe("session.attach", sessionAttachSubscribeEffectSchema, (input) =>
    sessionAttachSubscribeSchema.safeParse(input),
  ),
];

const pathKey = (path: Path): string =>
  path.length === 0 ? "<root>" : path.join(".");

/** Every way a probe breaks the strict-decode rule, by operation and path. */
const audit = (probe: Probe): string[] => {
  const { ast, decode, inputPath, operationId, request } = probe;
  if (request === undefined) return [`${operationId}: no valid request`];
  const base = decode(request);
  if (!base.success) return [`${operationId}: its valid request fails`];
  const closed = closedObjects([ast], request);
  const probed = closed.some(({ path }) => pathKey(path) === pathKey(inputPath))
    ? closed
    : [...closed, { empty: false, path: inputPath }];
  return probed.flatMap(({ empty, path }) => {
    const label = `${operationId} ${pathKey(path)}`;
    const result = decode(withExcess(request, path));
    if (result.success) return [`${label}: accepts an unknown key`];
    const { issue } = result.error as Schema.SchemaError;
    return empty || namesProbe(issue)
      ? []
      : [`${label}: refuses an unknown key without an unexpected-key issue`];
  });
};

describe("strict request decoding", () => {
  it("covers every operation in the Node API registry", () => {
    expect(probes.map(({ operationId }) => operationId).toSorted()).toEqual(
      NODE_API_OPERATION_REGISTRY.map(
        ({ operationId }) => operationId,
      ).toSorted(),
    );
    expect(probes).toHaveLength(NODE_API_OPERATION_REGISTRY.length);
    expect(
      probes.filter(({ inputPath }) => inputPath[0] === "payload"),
    ).toHaveLength(NODE_API_HTTP_OPERATION_IDS.length);
  });

  it("refuses an unknown key in every strict object of every request", () => {
    const findings = probes.flatMap(audit);
    const unexplained = findings.filter(
      (finding) => !Object.hasOwn(ACCEPTS_EXCESS, finding.split(":")[0] ?? ""),
    );
    const stale = Object.keys(ACCEPTS_EXCESS).filter(
      (key) => !findings.some((finding) => finding.split(":")[0] === key),
    );
    expect({ stale, unexplained }).toEqual({ stale: [], unexplained: [] });
  });

  it("probes nested objects, not only the top level", () => {
    const nested = probes.filter(
      (probe) =>
        probe.request !== undefined &&
        closedObjects([probe.ast], probe.request).some(
          ({ path }) => path.length > probe.inputPath.length,
        ),
    );
    expect(nested.length).toBeGreaterThan(0);
  });
});
