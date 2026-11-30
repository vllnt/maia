import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect, FileSystem, Redacted } from "effect";

import { showAuthenticatedClientContext } from "../invocation-context/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import {
  githubKeyRef,
  type SecretStoreService,
} from "../secret-store/index.js";

import type { GithubRequest, GithubResult } from "./contract.js";
import type { GithubDatabaseOperations } from "./database-operations.js";
import { encodeAppKey } from "./key.js";

export type GithubRequestServices = {
  /** Node-private parent of every Connection's root; a GitHub key sits in its own root there. */
  readonly accountsDirectory: string;
  readonly database: Pick<
    GithubDatabaseOperations,
    "executeGithubRequest" | "replayGithubRequest"
  >;
  /**
   * Whether the host's `gh` reader may read: it fails naming what is
   * missing. Absent where the Node composes no reader.
   */
  readonly host?: { readonly ready: Effect.Effect<void, NodeRuntimeError> };
  readonly profile: string;
  /** App key custody; absent where the Node has no secret store. */
  readonly secrets?: SecretStoreService;
};

const readsThroughHost = (request: GithubRequest): boolean =>
  request.method === "pr.link" && request.parameters.connectionId === undefined;

/**
 * A link without a Connection reads through the host's `gh`, so it needs host
 * authority and a signed-in `gh` first; the refusal names which is missing.
 */
const requireHostReader = (
  services: GithubRequestServices,
): Effect.Effect<void, NodeRuntimeError> =>
  services.host === undefined
    ? Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          "This Node reads no pull request without a GitHub App Connection; link it with --connection.",
        ),
      )
    : services.host.ready;

/**
 * A change through the host's `gh`: a retried command id returns its first
 * receipt before the readiness check runs again, so a `gh` that signed out
 * since cannot hide a link the Node already made.
 */
const linkThroughHost = (
  services: GithubRequestServices,
  actorId: string,
  request: GithubRequest,
) =>
  Effect.gen(function* () {
    const replayed = yield* services.database.replayGithubRequest(
      actorId,
      request,
    );
    if (replayed !== undefined) return replayed;
    yield* requireHostReader(services);
    return yield* services.database.executeGithubRequest(actorId, request);
  });

type CreateRequest = Extract<
  GithubRequest,
  { readonly method: "connection.github.create" }
>;

const operatorRequired = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "GitHub Connections and pull request links require an authenticated operator without an Invocation attachment.",
  );

/** The Node's secret store, checked against the key before any record exists. */
const requireStoreFor = (
  secrets: SecretStoreService | undefined,
  key: Redacted.Redacted,
): Effect.Effect<SecretStoreService, NodeRuntimeError> => {
  if (secrets === undefined)
    return Effect.fail(
      makeNodeRuntimeError(
        "command_not_implemented",
        "This Node has no secret store for GitHub App keys.",
      ),
    );
  return Buffer.byteLength(Redacted.value(key)) > secrets.maximumBytes
    ? Effect.fail(
        makeNodeRuntimeError(
          "configuration_invalid",
          `The GitHub App key is over the ${String(secrets.maximumBytes)}-byte limit of this Node's secret store; use a 2048-bit key.`,
        ),
      )
    : Effect.succeed(secrets);
};

const prepareRoot = (path: string) =>
  FileSystem.FileSystem.pipe(
    Effect.flatMap((fileSystem) =>
      fileSystem.makeDirectory(path, { mode: 0o700, recursive: true }),
    ),
    Effect.provide(NodeFileSystem.layer),
    Effect.mapError(() =>
      makeNodeRuntimeError(
        "storage_failed",
        "The GitHub Connection root could not be prepared.",
      ),
    ),
  );

/**
 * Journals the Connection without its key, then stores the key in the Node's
 * secret store. A key that is not an RSA key, or is over the store's limit,
 * stops before the record exists. A retry with the same command id replays
 * the record and stores the key if the first attempt stopped before it.
 */
const createConnection = Effect.fn("Github.createConnection")(function* (
  services: GithubRequestServices,
  actorId: string,
  request: CreateRequest,
) {
  const key = yield* encodeAppKey(request.parameters.privateKey);
  const secrets = yield* requireStoreFor(services.secrets, key);
  const result = yield* services.database.executeGithubRequest(
    actorId,
    request,
  );
  if (result.method !== "connection.github.create")
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "storage_corrupt",
        "The GitHub Connection result is not a creation.",
      ),
    );
  const { connectionId } = result.connection;
  yield* prepareRoot(join(services.accountsDirectory, connectionId));
  const keyCustody = yield* secrets.put(githubKeyRef(connectionId), key);
  return { ...result, keyCustody };
});

// Precondition: the Node transport authenticated the profile's operator.
// Attached Maia-launched principals never manage GitHub Connections.
export const executeGithubRequest = Effect.fn("Github.executeRequest")(
  function* (
    services: GithubRequestServices,
    request: GithubRequest,
    invocationCredential?: Uint8Array,
  ): Effect.fn.Return<GithubResult, NodeRuntimeError> {
    if (invocationCredential !== undefined)
      return yield* Effect.fail(operatorRequired());
    const client = yield* showAuthenticatedClientContext(services.profile);
    if (client.attachmentUsed || client.principal.kind !== "client")
      return yield* Effect.fail(operatorRequired());
    if (readsThroughHost(request))
      return yield* linkThroughHost(services, client.actorId, request);
    return request.method === "connection.github.create"
      ? yield* createConnection(services, client.actorId, request)
      : yield* services.database.executeGithubRequest(client.actorId, request);
  },
);
