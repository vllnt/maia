import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { type PrStatusResult, prStatusResultSchema } from "@maiaos/protocol";
import { Effect, FileSystem, Redacted, Semaphore } from "effect";

import { showAuthenticatedClientContext } from "../invocation-context/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import {
  githubKeyRef,
  type SecretStoreService,
} from "../secret-store/index.js";
import type { PreviewProofs } from "../session/preview-proof/index.js";

import {
  type CheckLogReads,
  type CodeHostChecks,
  confirmRerun,
  makeCheckLogReads,
  type PrChecksServices,
  type PrChecksStore,
  previewRerun,
  readCheckLogs,
} from "./checks/index.js";
import { type GithubAppClient, makeGithubClient } from "./client/index.js";
import { encodeAppKey, loadInstallation } from "./client/index.js";
import type { GithubDatabaseOperations } from "./database-operations.js";
import type { WatchedLink } from "./records/index.js";
import {
  type GithubChecksRequest,
  type GithubRequest,
  type GithubResult,
  isGithubChecksRequest,
} from "./records/index.js";

/** What reads linked pull requests' checks for the Node's life: an App client with its token cache, the log read counts and the one rerun lock. */
export type PrChecksResource = {
  readonly appClient: GithubAppClient;
  readonly logReads: CheckLogReads;
  readonly rerunLock: Semaphore.Semaphore;
};

/** One per Node, over the HTTP client the caller provides. */
export const makePrChecksResource = Effect.all({
  appClient: makeGithubClient(),
  logReads: makeCheckLogReads,
  rerunLock: Semaphore.make(1),
});

type PrStatus = PrStatusResult["statuses"][number];

export type GithubRequestServices = {
  /** Node-private parent of every Connection's root; a GitHub key sits in its own root there. */
  readonly accountsDirectory: string;
  /**
   * What reads a linked pull request's checks for the life of the Node: an
   * App client with its own token cache, and each link's recent log reads.
   * Absent where the Node composes none.
   */
  readonly checks?: PrChecksResource & {
    readonly previewProofs: PreviewProofs;
  };
  /**
   * The Workspace code host read (`CodeHostListing.pullRequest`), which
   * `pr.status` reads a host link's summary through, behind its cache.
   * Absent where the Node composes none.
   */
  readonly codeHost?: {
    readonly pullRequest: (target: {
      readonly number: number;
      readonly repository: string;
    }) => Effect.Effect<
      | Required<Pick<PrStatus, "summary">>
      | Required<Pick<PrStatus, "summaryError">>
    >;
  };
  readonly database: Pick<
    GithubDatabaseOperations,
    "executeGithubRequest" | "replayGithubRequest" | keyof PrChecksStore
  >;
  /**
   * Whether the host's `gh` reader may read: it fails naming what is
   * missing; and its checks. Absent where the Node composes no reader.
   */
  readonly host?: {
    readonly checks?: CodeHostChecks;
    readonly ready: Effect.Effect<void, NodeRuntimeError>;
  };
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

/**
 * Each link the host's `gh` reads, with its summary or why there is none,
 * through the code host read's cache; a link through an App Connection keeps
 * what its poll read alone.
 */
const withSummaries = (
  services: GithubRequestServices,
  result: PrStatusResult,
): Effect.Effect<PrStatusResult, NodeRuntimeError> => {
  const { codeHost } = services;
  if (codeHost === undefined) return Effect.succeed(result);
  return Effect.forEach(
    result.statuses,
    (status) =>
      status.link.connectionId === undefined
        ? Effect.map(codeHost.pullRequest(status.link), (read) => ({
            ...status,
            ...read,
          }))
        : Effect.succeed(status),
    { concurrency: "unbounded" },
  ).pipe(
    Effect.flatMap((statuses) =>
      Effect.try({
        catch: () =>
          makeNodeRuntimeError(
            "internal_error",
            "The pull request status is invalid.",
          ),
        try: () => prStatusResultSchema.parse({ ...result, statuses }),
      }),
    ),
  );
};

/** What the checks operations reach: the readers, the log read counts, the proofs and the store. */
const noReader = () =>
  Effect.fail(
    makeNodeRuntimeError(
      "command_not_implemented",
      "This Node has no reader for this pull request's code host.",
    ),
  );

const checksServicesOf = (
  services: GithubRequestServices,
): Effect.Effect<PrChecksServices<WatchedLink>, NodeRuntimeError> => {
  const { checks, database, host, secrets } = services;
  if (checks === undefined)
    return Effect.fail(
      makeNodeRuntimeError(
        "command_not_implemented",
        "This Node reads no pull request checks.",
      ),
    );
  /** A link's installation reads it, or the host's `gh` when it names no Connection. */
  const checksFor = ({
    app,
  }: WatchedLink): Effect.Effect<CodeHostChecks, NodeRuntimeError> => {
    if (app === undefined)
      return host?.checks === undefined
        ? noReader()
        : Effect.as(host.ready, host.checks);
    return secrets === undefined
      ? noReader()
      : Effect.map(loadInstallation(secrets, app), checks.appClient.checksFor);
  };
  return Effect.succeed({
    checksFor,
    logReads: checks.logReads,
    previewProofs: checks.previewProofs,
    rerunLock: checks.rerunLock,
    store: database,
  });
};

/** A linked pull request's checks: read their logs, preview a rerun, confirm one. */
const executeChecksRequest = (
  services: GithubRequestServices,
  actorId: string,
  request: GithubChecksRequest,
): Effect.Effect<GithubResult, NodeRuntimeError> =>
  Effect.flatMap(
    checksServicesOf(services),
    (checks): Effect.Effect<GithubResult, NodeRuntimeError> => {
      switch (request.method) {
        case "pr.checks.log.read":
          return readCheckLogs(checks, actorId, request.parameters);
        case "pr.checks.rerun.confirm":
          return confirmRerun(checks, actorId, request.parameters);
        case "pr.checks.rerun.preview":
          return previewRerun(checks, actorId, request.parameters);
      }
    },
  );

/**
 * One request as an actor the caller authenticated: the operator, or a
 * Session whose own scope the caller checked first.
 */
export const executeGithubRequestAs = Effect.fn("Github.executeRequestAs")(
  function* (
    services: GithubRequestServices,
    actorId: string,
    request: GithubRequest,
  ): Effect.fn.Return<GithubResult, NodeRuntimeError> {
    if (isGithubChecksRequest(request))
      return yield* executeChecksRequest(services, actorId, request);
    if (readsThroughHost(request))
      return yield* linkThroughHost(services, actorId, request);
    if (request.method === "connection.github.create")
      return yield* createConnection(services, actorId, request);
    const result = yield* services.database.executeGithubRequest(
      actorId,
      request,
    );
    return result.method === "pr.status"
      ? yield* withSummaries(services, result)
      : result;
  },
);

// Precondition: the Node transport authenticated the profile's operator.
// Attached Maia-launched principals never manage GitHub Connections; a
// Session's own credential reaches its pull requests through the Session
// request path, which scopes them to the Session.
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
    return yield* executeGithubRequestAs(services, client.actorId, request);
  },
);
