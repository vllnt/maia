import { Buffer } from "node:buffer";

import {
  type InvocationContextShowResult,
  type LocalNodeRequestPayload,
  SECRET_PREVIEW_TTL_MILLISECONDS,
  type SecretSetConfirmParameters,
  type SecretSetConfirmResult,
  type SecretSetPreviewParameters,
  type SecretSetPreviewResult,
  secretSetPreviewResultSchema,
} from "@maiaos/protocol";
import { Clock, Effect, Redacted } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import {
  namedSecretRef,
  type SecretStoreService,
} from "../secret-store/index.js";

import { requireNamedCustody } from "./custody.js";
import type { SecretRecords } from "./records.js";
import {
  secretAlreadySet,
  type SecretBinding,
  secretSetInputDigest,
  storedBinding,
} from "./store.js";

export type SecretRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: `secret.${string}` }
>;

export const isSecretRequest = (
  request: LocalNodeRequestPayload,
): request is SecretRequest => request.method.startsWith("secret.");

type SecretResult = SecretSetConfirmResult | SecretSetPreviewResult;

/**
 * What the handler runs on: the journal side, the Node's secret store and the
 * read of the authenticated client's invocation context that the Node composes
 * from its profile. A Node built without a secret store holds no values.
 */
export type SecretRequestServices = {
  readonly client: Effect.Effect<InvocationContextShowResult, NodeRuntimeError>;
  readonly records: SecretRecords;
  readonly store?: SecretStoreService;
};

const operatorRequired = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "Setting a secret requires an authenticated person without an Invocation attachment.",
  );

const sessionOnly = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "A Session asks for a secret with its own credential; a person sets one with the secret command.",
  );

const requireStore = (
  services: SecretRequestServices,
): Effect.Effect<SecretStoreService, NodeRuntimeError> =>
  services.store === undefined
    ? Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          "This Node has no secret store.",
        ),
      )
    : Effect.succeed(services.store);

const requireUnset = (services: SecretRequestServices, name: string) =>
  services.records
    .revision(name)
    .pipe(
      Effect.flatMap((revision) =>
        revision === "0" ? Effect.void : Effect.fail(secretAlreadySet(name)),
      ),
    );

/** A header names where an origin's request carries the value; alone it binds nothing. */
const requireOriginForHeader = ({
  header,
  origin,
}: SecretSetPreviewParameters) =>
  header !== undefined && origin === undefined
    ? Effect.fail(
        makeNodeRuntimeError(
          "configuration_invalid",
          "A secret header needs an origin: name the https origin the secret may go to.",
        ),
      )
    : Effect.void;

const scopeInvalid = (message: string) =>
  Effect.fail(makeNodeRuntimeError("configuration_invalid", message));

/**
 * A scope a person names: a Workspace and its own Project, both exact, and
 * always with an origin, since a secret that goes nowhere reaches no Session.
 */
const requireNamedScope = (
  services: SecretRequestServices,
  { origin, projectId, workspaceId }: SecretBinding,
): Effect.Effect<void, NodeRuntimeError> => {
  if (projectId === undefined && workspaceId === undefined) return Effect.void;
  if (origin === undefined)
    return scopeInvalid(
      "A Workspace and Project need an origin: name the https origin the secret may go to.",
    );
  if (projectId === undefined || workspaceId === undefined)
    return scopeInvalid(
      "Name both the Workspace and the Project whose Sessions may use the secret.",
    );
  return services.records
    .workspaceProject(workspaceId)
    .pipe(
      Effect.flatMap((owner) =>
        owner === projectId
          ? Effect.void
          : scopeInvalid(
              `No Workspace ${workspaceId} exists in Project ${projectId}.`,
            ),
      ),
    );
};

/**
 * The Workspace and Project whose Sessions may use the secret: the ones a
 * person names, or else those of the Session whose open card asks for the
 * name. Cards from more than one scope take a named one; with neither, the
 * secret reaches no Session.
 */
const resolveScope = (
  services: SecretRequestServices,
  parameters: SecretSetPreviewParameters,
): Effect.Effect<SecretBinding, NodeRuntimeError> => {
  const { name, origin, projectId, workspaceId } = parameters;
  if (
    origin === undefined ||
    projectId !== undefined ||
    workspaceId !== undefined
  )
    return requireNamedScope(services, parameters).pipe(Effect.as({}));
  return services.records.requestScopes(name).pipe(
    Effect.flatMap((scopes) => {
      const [only] = scopes;
      if (scopes.length > 1)
        return scopeInvalid(
          `Sessions of ${String(scopes.length)} Workspaces ask for ${name}; name the one to bind with --workspace and --project.`,
        );
      return Effect.succeed(only ?? {});
    }),
  );
};

/** A name that holds no value yet, and the scope its set binds. */
const unsetBinding = (
  services: SecretRequestServices,
  parameters: SecretSetPreviewParameters,
): Effect.Effect<SecretBinding, NodeRuntimeError> =>
  requireUnset(services, parameters.name).pipe(
    Effect.andThen(resolveScope(services, parameters)),
    Effect.map((scope) => ({ ...parameters, ...scope })),
  );

/**
 * A retry of a set its command already confirmed names the origin and header
 * of that set again, and previews its stored scope; another origin, header,
 * Workspace or Project is a conflict.
 */
const sameBinding = (
  parameters: SecretSetPreviewParameters,
  prior: SecretBinding,
): Effect.Effect<SecretBinding, NodeRuntimeError> => {
  const { header, origin }: SecretBinding = storedBinding(parameters);
  const { name, projectId, workspaceId } = parameters;
  return origin === prior.origin &&
    header === prior.header &&
    (projectId === undefined || projectId === prior.projectId) &&
    (workspaceId === undefined || workspaceId === prior.workspaceId)
    ? Effect.succeed(prior)
    : Effect.fail(
        makeNodeRuntimeError(
          "storage_conflict",
          `The command identifier set ${name} with another origin, header or scope.`,
        ),
      );
};

/** The preview a person reads: the name, the binding and the digest a confirmation repeats. */
const previewResult = ({
  actorId,
  expiresAt,
  issued,
  parameters,
}: {
  readonly actorId: string;
  readonly expiresAt: string;
  readonly issued: number;
  readonly parameters: SecretSetPreviewParameters;
}) => {
  const binding = { ...storedBinding(parameters), name: parameters.name };
  return Effect.try({
    catch: () =>
      makeNodeRuntimeError("internal_error", "The secret preview is invalid."),
    try: () =>
      secretSetPreviewResultSchema.parse({
        ...binding,
        actorId,
        expectedRevision: "0",
        expiresAt,
        inputDigest: secretSetInputDigest({ ...binding, actorId, expiresAt }),
        issuedAt: new Date(issued).toISOString(),
        method: "secret.set.preview",
      }),
  });
};

const preview = Effect.fn("Secret.preview")(function* (
  services: SecretRequestServices,
  actorId: string,
  parameters: SecretSetPreviewParameters,
): Effect.fn.Return<SecretSetPreviewResult, NodeRuntimeError> {
  const { commandId, name } = parameters;
  yield* requireOriginForHeader(parameters);
  yield* requireNamedCustody(yield* requireStore(services));
  const prior =
    commandId === undefined
      ? undefined
      : yield* services.records.setOfCommand({ actorId, commandId, name });
  const bound =
    prior === undefined
      ? yield* unsetBinding(services, parameters)
      : yield* sameBinding(parameters, prior);
  const issued = yield* Clock.currentTimeMillis;
  const expiresAt = new Date(
    issued + SECRET_PREVIEW_TTL_MILLISECONDS,
  ).toISOString();
  return yield* previewResult({
    actorId,
    expiresAt,
    issued,
    parameters: { ...bound, name },
  });
});

const previewExpired = () =>
  makeNodeRuntimeError(
    "secret_preview_expired",
    "The secret preview ran out; preview again before confirming.",
  );

const previewChanged = () =>
  makeNodeRuntimeError(
    "secret_preview_changed",
    "The confirmation does not match a preview of this Node; preview again before confirming.",
  );

/**
 * The confirmation must be the one a preview of this Node gives: the digest
 * binds the actor, the name, revision `0`, the expiry, the origin and header
 * and the Workspace and Project, and the expiry sits inside the window a
 * preview allows.
 */
const requireFreshPreview = (
  actorId: string,
  parameters: SecretSetConfirmParameters,
  at: number,
): Effect.Effect<void, NodeRuntimeError> => {
  const expires = Date.parse(parameters.expiresAt);
  if (expires <= at) return Effect.fail(previewExpired());
  const matches =
    parameters.expectedRevision === "0" &&
    expires <= at + SECRET_PREVIEW_TTL_MILLISECONDS &&
    parameters.inputDigest ===
      secretSetInputDigest({
        ...storedBinding(parameters),
        actorId,
        expiresAt: parameters.expiresAt,
        name: parameters.name,
      });
  return matches ? Effect.void : Effect.fail(previewChanged());
};

/**
 * Finishes a set a stopped attempt left half done: the store keeps a value for
 * the name, and the journal does not record it yet. The confirmation completes
 * the set when it carries that value and fails when it carries another. A
 * replay never reads the store, so no retry learns anything about a stored
 * value.
 */
const requireKeptValue = (
  store: SecretStoreService,
  { name, secretValue }: SecretSetConfirmParameters,
) =>
  store
    .get(namedSecretRef(name))
    .pipe(
      Effect.flatMap((held) =>
        Redacted.value(held) === secretValue
          ? Effect.void
          : Effect.fail(secretAlreadySet(name)),
      ),
    );

/** The Node refuses a value over the byte limit of its store before the store keeps anything. */
const requireFitsStore = (store: SecretStoreService, secretValue: string) =>
  Buffer.byteLength(secretValue) > store.maximumBytes
    ? Effect.fail(
        makeNodeRuntimeError(
          "configuration_invalid",
          `The secret is over the ${String(store.maximumBytes)}-byte limit of this Node's secret store.`,
        ),
      )
    : Effect.void;

/**
 * Stores the value a person typed and records that the name holds one. The
 * receipt, the event and the result carry the name; the value reaches the
 * secret store alone. A retry with the same command ID replays the receipt
 * whatever value it carries, so a retry is no way to test a guess against the
 * stored value. A store that kept a value from an attempt that stopped before
 * its record takes the same value, and refuses a different one.
 */
const confirm = Effect.fn("Secret.confirm")(function* (
  services: SecretRequestServices,
  actorId: string,
  parameters: SecretSetConfirmParameters,
): Effect.fn.Return<SecretSetConfirmResult, NodeRuntimeError> {
  const store = yield* requireStore(services);
  yield* requireNamedCustody(store);
  const { name, secretValue } = parameters;
  yield* requireOriginForHeader(parameters);
  yield* requireFitsStore(store, secretValue);
  const replayed = yield* services.records.findSet(actorId, parameters);
  if (replayed !== undefined) return replayed;
  yield* requireUnset(services, name);
  yield* requireNamedScope(services, parameters);
  yield* requireFreshPreview(
    actorId,
    parameters,
    yield* Clock.currentTimeMillis,
  );
  const custody = yield* store.put(
    namedSecretRef(name),
    Redacted.make(secretValue),
  );
  if (custody === "kept") yield* requireKeptValue(store, parameters);
  return yield* services.records.recordSet(actorId, parameters);
});

/**
 * Precondition: the Node transport authenticated a client and refused
 * coordinators and Session credentials. A person previews and confirms; a
 * Session asks by name through its own credential, never here.
 */
export const executeSecretRequest = Effect.fn("Secret.executeRequest")(
  function* (
    services: SecretRequestServices,
    request: SecretRequest,
    invocationCredential?: Uint8Array,
  ): Effect.fn.Return<SecretResult, NodeRuntimeError> {
    if (invocationCredential !== undefined)
      return yield* Effect.fail(operatorRequired());
    const client = yield* services.client;
    if (client.attachmentUsed) return yield* Effect.fail(operatorRequired());
    switch (request.method) {
      case "secret.http":
      case "secret.reference":
      case "secret.request":
        return yield* Effect.fail(sessionOnly());
      case "secret.set.confirm":
        return yield* confirm(services, client.actorId, request.parameters);
      case "secret.set.preview":
        return yield* preview(services, client.actorId, request.parameters);
      default:
        return request satisfies never;
    }
  },
);
