import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import { type Connection, isLoopbackGatewayBaseUrl } from "@maiaos/protocol";
import {
  Deferred,
  Effect,
  FileSystem,
  Layer,
  Option,
  Redacted,
  Schema,
  type Scope,
  Stream,
} from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import type { GatewayAccess } from "../../connection/gateway/index.js";
import {
  makeNodeRuntimeError,
  makeProcessExitError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

/** A gateway Session's Connection, with the access its launch pre-check read. */
export type GatewayProxyRequest = {
  readonly access: GatewayAccess;
  readonly connection: Connection;
  readonly sessionId: string;
};

export type GatewayProxyEndpoint = {
  /** `http://127.0.0.1:<port>`, fixed for the Session's whole life. */
  readonly baseUrl: string;
  /** Fails once the proxy stopped and could not come back on its port. */
  readonly lost: Effect.Effect<never, NodeRuntimeError>;
  /** The bearer token this Session alone presents; never the gateway's key. */
  readonly token: Redacted.Redacted;
};

/** Starts a Session's model proxy in the Session's scope; closing the scope stops it. */
export type GatewayProxy = (
  request: GatewayProxyRequest,
) => Effect.Effect<GatewayProxyEndpoint, NodeRuntimeError, Scope.Scope>;

export type GatewayProxySupervisorOptions = {
  readonly accountsDirectory: string;
  /** The built `maia-model-proxy.mjs`, which `node` runs. */
  readonly entry: string;
  readonly node: string;
  /** Its secret-store marker selects the profile's managed store. */
  readonly stateDirectory: string;
};

/** The restarts a Session's proxy gets on its own port before its conversation ends. */
export const GATEWAY_PROXY_RESTARTS = 3;

const START_FAILED = makeNodeRuntimeError(
  "transport_failed",
  "The gateway's model proxy did not start for this Session; check that the gateway Connection's key is readable and run 'maia status'.",
);
/** A process exit: the Session recovers as for any runtime that stopped, and a stopping Node keeps it. */
const LOST = makeProcessExitError(
  "The gateway's model proxy for this Session stopped and could not restart on its port.",
);
const isPort = (port: number) =>
  Number.isInteger(port) && port >= 1 && port <= 65_535;

const decodeReady = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ port: Schema.Number })),
);

type Incarnation = {
  readonly options: GatewayProxySupervisorOptions;
  readonly port: number;
  readonly request: GatewayProxyRequest;
  readonly spawner: ChildProcessSpawner["Service"];
  readonly token: Redacted.Redacted;
};

/**
 * The proxy on loopback with the gateway as its one upstream (a loopback
 * gateway admitted explicitly) and the key where the account keeps it: the
 * profile's stores, or the one referenced variable, its whole environment.
 */
const proxyArguments = ({ options, port, request }: Incarnation) => {
  const { access, connection } = request;
  const keyEnvironment = connection.gateway?.keyEnv;
  return [
    options.entry,
    "--host",
    "127.0.0.1",
    "--port",
    String(port),
    "--upstream",
    access.baseUrl,
    "--connection",
    connection.connectionId,
    ...(keyEnvironment === undefined
      ? [
          "--accounts-directory",
          options.accountsDirectory,
          "--state-directory",
          options.stateDirectory,
        ]
      : ["--key-env", keyEnvironment]),
    ...(isLoopbackGatewayBaseUrl(access.baseUrl)
      ? ["--allow-loopback-upstream"]
      : []),
  ];
};

/** The token goes on standard input; no value is an argument. */
const proxyCommand = (life: Incarnation) => {
  const keyEnvironment = life.request.connection.gateway?.keyEnv;
  const { key } = life.request.access;
  return ChildProcess.make(life.options.node, proxyArguments(life), {
    env: keyEnvironment === undefined ? {} : { [keyEnvironment]: key },
    extendEnv: false,
    forceKillAfter: "2 seconds",
    stderr: "ignore",
    stdin: Stream.make(
      new TextEncoder().encode(`${Redacted.value(life.token)}\n`),
    ),
    stdout: "pipe",
  });
};

/**
 * One life of the proxy: it starts, names its port (the one asked for, or
 * any for port 0) within 15 seconds, and runs until it exits. Its scope stops
 * it when the Session's scope interrupts the supervisor.
 */
const incarnation = (
  life: Incarnation,
  onReady: (port: number) => Effect.Effect<unknown> = () => Effect.void,
): Effect.Effect<void, NodeRuntimeError> =>
  Effect.gen(function* () {
    const handle = yield* life.spawner.spawn(proxyCommand(life));
    const ready = yield* handle.stdout.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.runHead,
      Effect.map(Option.getOrElse(() => "")),
      Effect.flatMap(decodeReady),
      Effect.timeout("15 seconds"),
      Effect.filterOrFail(
        ({ port }) => isPort(port) && (life.port === 0 || port === life.port),
        () => START_FAILED,
      ),
    );
    yield* onReady(ready.port);
    yield* Effect.ignore(handle.exitCode);
  }).pipe(
    Effect.scoped,
    Effect.mapError(() => START_FAILED),
  );

/** Brings an exited proxy back on its port until it runs out of restarts, then fails `lost`. */
const restart = (
  life: Incarnation,
  lost: Deferred.Deferred<never, NodeRuntimeError>,
  left: number,
): Effect.Effect<void> =>
  left === 0
    ? Effect.logError("the gateway's model proxy stopped for good").pipe(
        Effect.andThen(Deferred.fail(lost, LOST)),
      )
    : Effect.logWarning("the gateway's model proxy exited; restarting").pipe(
        Effect.annotateLogs({ left }),
        Effect.andThen(Effect.sleep("250 millis")),
        Effect.andThen(Effect.ignore(incarnation(life))),
        Effect.andThen(Effect.suspend(() => restart(life, lost, left - 1))),
      );

/**
 * Starts the Session's proxy on a fresh loopback port with a fresh token. An
 * exit brings it back on that port, the address the executor holds, with the
 * same token, at most `GATEWAY_PROXY_RESTARTS` times; then `lost` fails, so
 * the conversation ends rather than reaching a stopped proxy.
 */
const superviseProxy = Effect.fn("GatewayProxy.supervise")(function* (
  spawner: ChildProcessSpawner["Service"],
  options: GatewayProxySupervisorOptions,
  request: GatewayProxyRequest,
) {
  const token = Redacted.make(randomBytes(32).toString("base64url"));
  const life = { options, port: 0, request, spawner, token };
  const ready = yield* Deferred.make<number, NodeRuntimeError>();
  const lost = yield* Deferred.make<never, NodeRuntimeError>();
  yield* Effect.forkScoped(
    incarnation(life, (port) => Deferred.succeed(ready, port)).pipe(
      Effect.andThen(Deferred.await(ready)),
      Effect.flatMap((port) =>
        restart({ ...life, port }, lost, GATEWAY_PROXY_RESTARTS),
      ),
      Effect.catch((error) => Deferred.fail(ready, error)),
      Effect.annotateLogs({ sessionId: request.sessionId }),
    ),
  );
  const port = yield* Deferred.await(ready);
  return {
    baseUrl: `http://127.0.0.1:${String(port)}`,
    lost: Deferred.await(lost),
    token,
  } satisfies GatewayProxyEndpoint;
});

/** One `maia-model-proxy` process per gateway Session, supervised in its scope. */
export const makeGatewayProxySupervisor = (
  options: GatewayProxySupervisorOptions,
): Effect.Effect<GatewayProxy, never, ChildProcessSpawner> =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner;
    return (request) => superviseProxy(spawner, options, request);
  });

const nodeSpawner = NodeChildProcessSpawner.layer.pipe(
  Layer.provideMerge(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
);

const untrusted = (entry: string) =>
  makeNodeRuntimeError(
    "configuration_invalid",
    `The Node does not run the model proxy at ${entry}: it must be a regular file that only its owner or root, and nobody else, can change, in directories the same holds for. Reinstall Maia in a directory only its owner can write.`,
  );

/** This user or root owns it; an owner the platform does not report fails closed. */
const ownedHere = (info: FileSystem.File.Info): boolean => {
  if (process.platform === "win32") return true;
  const owner = Option.getOrUndefined(info.uid);
  const self = process.geteuid?.();
  return (
    owner !== undefined && self !== undefined && (owner === self || owner === 0)
  );
};
const unshared = (info: FileSystem.File.Info) =>
  process.platform === "win32" || (info.mode & 0o022) === 0;
/** A folder no one else can change, or root's sticky one such as /tmp, where no one renames another's entry. */
const safeFolder = (info: FileSystem.File.Info) =>
  info.type === "Directory" &&
  ownedHere(info) &&
  (unshared(info) ||
    (Option.contains(info.uid, 0) && (info.mode & 0o1000) !== 0));
/** On the path as given, a link counts when its owner does; the walk checks the folder holding it. */
const safeHop = (info: FileSystem.File.Info) =>
  safeFolder(info) || (info.type === "SymbolicLink" && ownedHere(info));

const ancestors = (directory: string): readonly string[] =>
  dirname(directory) === directory
    ? [directory]
    : [directory, ...ancestors(dirname(directory))];

/**
 * The proxy file's canonical path, refused as a link, a file others can write,
 * or when someone else could replace a folder or link on the path as given or
 * a folder on the canonical one, as the terminal screen sidecar's check does.
 */
export const trustedProxyEntry = (
  entry: string,
): Effect.Effect<string, NodeRuntimeError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const files = yield* FileSystem.FileSystem;
    const leaf = yield* files.lstat(entry);
    const given = yield* Effect.forEach(ancestors(dirname(entry)), (path) =>
      files.lstat(path),
    );
    const canonical = yield* files.realPath(entry);
    const resolved = yield* Effect.forEach(
      ancestors(dirname(canonical)),
      (path) => files.lstat(path),
    );
    const trusted =
      leaf.type === "File" &&
      ownedHere(leaf) &&
      unshared(leaf) &&
      given.every(safeHop) &&
      resolved.every(safeFolder);
    return trusted ? canonical : yield* Effect.fail(untrusted(entry));
  }).pipe(
    Effect.catchTag("PlatformError", () => Effect.fail(untrusted(entry))),
  );

/**
 * The production supervisor: this Node's own runtime runs the model proxy the
 * build places beside its bundle, after checking that file at each launch.
 * The proxy reads the profile's key stores itself.
 */
export const nodeGatewayProxy =
  (
    stateDirectory: string,
    accountsDirectory: string,
    entry = join(
      dirname(fileURLToPath(import.meta.url)),
      "maia-model-proxy.mjs",
    ),
  ): GatewayProxy =>
  (request) =>
    trustedProxyEntry(entry).pipe(
      Effect.flatMap((checked) =>
        makeGatewayProxySupervisor({
          accountsDirectory,
          entry: checked,
          node: process.execPath,
          stateDirectory,
        }),
      ),
      Effect.flatMap((proxy) => proxy(request)),
      Effect.provide(nodeSpawner),
    );
