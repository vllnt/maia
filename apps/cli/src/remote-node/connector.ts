import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import {
  type Connection,
  EXECUTOR_IDS,
  type LocalNodeStatusResult,
  MaiaClientError,
  type RemoteNodeRecord,
} from "@maiaos/sdk";
import {
  bridgeScript,
  type LocalNodeEffectClient,
  NO_SSH_STDERR,
  type NodeApiEffectDiscoveryOptions,
  type NodeBridge,
  openNodeBridge,
  readSshStderr,
  shellQuote,
  sshCommandArguments,
  type SshFailure,
  type SshStderrReader,
} from "@maiaos/sdk/node/effect";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import { isPlatformError } from "effect/PlatformError";
import * as ChildProcess from "effect/process/ChildProcess";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import {
  type CliNodeConnection,
  type CliNodeConnector,
  connectLocalNode,
  discoveryOptionsFor,
  newCliIdentifier,
} from "../local-node/index.js";

/** What starts the `ssh` process: the real one, or a test's stand-in. */
export type SshLayer = Layer.Layer<ChildProcessSpawner>;

const spawner: SshLayer = NodeChildProcessSpawner.layer.pipe(
  Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
);

const BRIDGE_DEADLINE = Duration.seconds(30);

/** A failure the CLI reports as the remote Node's own, never as the local Node's. */
const unreachable = (name: string, reason: string) =>
  new MaiaClientError("transport_failure", reason, {
    remoteError: {
      code: "node_unavailable",
      message: `Remote Node ${name}: ${reason}`,
      retryable: true,
    },
  });

/** A name no registered Node has is a usage error, not an outage: retrying cannot help. */
const unknownNode = (name: string) =>
  new MaiaClientError("transport_failure", "no Node has this name", {
    remoteError: {
      code: "invalid_argument",
      message: `No Node is named '${name}'; see maia node list.`,
      retryable: false,
    },
  });

/** The registry's record of `name`, from the local Node. */
export const readRemoteNode = (
  connector: CliNodeConnector,
  options: NodeApiEffectDiscoveryOptions,
  name: string,
) =>
  Effect.gen(function* () {
    const local = yield* connector(options);
    const messageId = yield* newCliIdentifier("request");
    const listed = yield* local.client.listRemoteNodes({}, { messageId });
    const node = listed.nodes.find((candidate) => candidate.name === name);
    if (node === undefined) return yield* Effect.fail(unknownNode(name));
    return node;
  });

/**
 * Whether a Node registered over SSH holds `name`. A registry this machine
 * cannot read counts as none, so a paired Node stays reachable while the
 * local Node is down.
 */
export const isRegisteredNode = (input: {
  readonly local?: CliNodeConnector;
  readonly name: string;
  readonly options: NodeApiEffectDiscoveryOptions;
}) => {
  const { principal: _mark, ...operator } = input.options;
  return readRemoteNode(
    input.local ?? connectLocalNode,
    operator,
    input.name,
  ).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );
};

export type RemoteBridge = {
  readonly attachSession: NodeBridge["attachSession"];
  readonly client: LocalNodeEffectClient;
  readonly closed: Effect.Effect<boolean>;
  /** The same Node as an external coordinator: each request and subscribe carries the coordinator mark. */
  readonly coordinator: LocalNodeEffectClient;
  readonly coordinatorAttachSession: NodeBridge["attachSession"];
  readonly status: LocalNodeStatusResult;
  readonly version: string;
};

/** `ssh` with the user's own configuration runs the profile's launcher. */
const spawnBridge = (node: RemoteNodeRecord) =>
  ChildProcess.make(
    "ssh",
    sshCommandArguments({
      host: node.host,
      script: bridgeScript(node.launcherPath),
    }),
    { stderr: "pipe", stdin: "pipe", stdout: "pipe" },
  );

/** Classifies what ssh prints as it arrives, keeping the most specific failure; no report shows ssh's words. */
const readStderr = (
  stderr: Stream.Stream<Uint8Array, unknown>,
  read: { reader: SshStderrReader },
) =>
  stderr.pipe(
    Stream.decodeText(),
    Stream.runForEach((chunk) =>
      Effect.sync(() => {
        read.reader = readSshStderr(read.reader, chunk);
      }),
    ),
    Effect.ignore,
    Effect.forkScoped,
  );

/** What a platform failure to start ssh says: its own message names the whole command line. */
const SSH_NOT_STARTED = "ssh could not be started.";

/** Why the bridge failed: Maia's own message, then a fixed sentence for the failure ssh printed. */
const reasonOf = (
  error: { readonly message: string },
  failure: SshFailure | undefined,
): string => {
  const own = isPlatformError(error) ? SSH_NOT_STARTED : error.message;
  const failed = own.endsWith(".") ? own : `${own}.`;
  return failure === undefined ? failed : `${failed} ${failure.message}`;
};

/** The bridge's Node, when it greets as the recorded profile. */
const asRecorded = (node: RemoteNodeRecord, bridge: NodeBridge) => {
  const {
    attachSession,
    client,
    closed,
    coordinator,
    coordinatorAttachSession,
    hello,
  } = bridge;
  return hello.status.profile === node.profile
    ? Effect.succeed({
        attachSession,
        client,
        closed,
        coordinator,
        coordinatorAttachSession,
        status: hello.status,
        version: hello.version,
      })
    : Effect.fail(
        unreachable(node.name, "the bridge answers for another profile."),
      );
};

/** Why a Node that is not ready refuses; a failed record clears with `maia node remove`. */
const notReady = ({ name, state }: RemoteNodeRecord): string =>
  state === "install_failed" || state === "remove_failed"
    ? `it is ${state}, not ready: remove it with 'maia node remove ${name}'.`
    : `it is ${state}, not ready.`;

/**
 * Opens the SSH stdio bridge to a ready Node in `scope`: the bridge must
 * greet as the recorded profile. Anything else fails closed, with a fixed
 * reason for the failure ssh printed; nothing falls back to the local Node.
 */
export const openRemoteBridge = (
  node: RemoteNodeRecord,
  scope: Scope.Scope,
  ssh: SshLayer = spawner,
): Effect.Effect<RemoteBridge, MaiaClientError> => {
  if (node.state !== "ready")
    return Effect.fail(unreachable(node.name, notReady(node)));
  const read = { reader: NO_SSH_STDERR };
  return Effect.gen(function* () {
    const handle = yield* spawnBridge(node);
    yield* readStderr(handle.stderr, read);
    const bridge = yield* openNodeBridge(handle, {
      helloDeadline: BRIDGE_DEADLINE,
    });
    return yield* asRecorded(node, bridge);
  }).pipe(
    Effect.provide(ssh),
    Effect.provideService(Scope.Scope, scope),
    Effect.mapError((error) =>
      error instanceof MaiaClientError
        ? error
        : unreachable(node.name, reasonOf(error, read.reader.failure)),
    ),
  );
};

/** What a command uses of the bridge: the coordinator's client when its requests carry the mark. */
const connectionOf = (
  bridge: RemoteBridge,
  principal: NodeApiEffectDiscoveryOptions["principal"],
): CliNodeConnection => ({
  attachSession:
    principal === undefined
      ? bridge.attachSession
      : bridge.coordinatorAttachSession,
  client: principal === undefined ? bridge.client : bridge.coordinator,
  status: bridge.status,
});

/** Where a connector keeps the bridge it opened, with the scope that holds its ssh process and readers. */
type BridgeCache = {
  entry?: { readonly bridge: RemoteBridge; readonly scope: Scope.Closeable };
};

/**
 * Opens the bridge in a scope of its own and, in the same uninterruptible
 * step, puts it in `cache` in place of the closed bridge there, whose scope
 * closes. An open that fails, or that the fleet's deadline interrupts, closes
 * its own scope at once and drops the closed bridge too. A cached bridge
 * holds its scope until a reopen replaces it or `scope` closes.
 */
const openIntoCache = (
  node: RemoteNodeRecord,
  { scope, ssh }: { readonly scope: Scope.Scope; readonly ssh?: SshLayer },
  cache: BridgeCache,
): Effect.Effect<RemoteBridge, MaiaClientError> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.flatMap(Scope.fork(scope), (attempt) =>
      restore(openRemoteBridge(node, attempt, ssh)).pipe(
        Effect.onExit((exit) => {
          const closed = cache.entry?.scope;
          if (Exit.isSuccess(exit))
            cache.entry = { bridge: exit.value, scope: attempt };
          else delete cache.entry;
          return Effect.andThen(
            closed === undefined ? Effect.void : Scope.close(closed, Exit.void),
            Exit.isSuccess(exit) ? Effect.void : Scope.close(attempt, exit),
          );
        }),
      ),
    ),
  );

/**
 * Routes a command to a registered Node: the local Node names its host and
 * launcher, and one bridge serves the requests of this invocation. Requests
 * that find no open bridge take turns, so concurrent first requests share one
 * open; a closed bridge reopens on the next request, which ends the closed
 * bridge's ssh process, writer and reader. A coordinator's
 * connection (`maia mcp`) marks each of its requests, so the remote Node
 * admits the coordinator tool operations alone.
 */
export const makeRemoteNodeConnector = (input: {
  readonly local?: CliNodeConnector;
  readonly name: string;
  readonly scope: Scope.Scope;
  readonly ssh?: SshLayer;
}): CliNodeConnector => {
  const local = input.local ?? connectLocalNode;
  const cache: BridgeCache = {};
  const opening = Semaphore.makeUnsafe(1);
  // Finding the host is this CLI's own step, so it reads the registry as the
  // operator; a coordinator's mark goes on the requests the remote Node serves.
  const open = ({
    principal: _mark,
    ...operator
  }: NodeApiEffectDiscoveryOptions) =>
    Effect.gen(function* () {
      const cached = cache.entry?.bridge;
      if (cached !== undefined && !(yield* cached.closed)) return cached;
      const node = yield* readRemoteNode(local, operator, input.name);
      return yield* openIntoCache(node, input, cache);
    }).pipe(Semaphore.withPermit(opening));
  return (
    options,
  ): Effect.Effect<CliNodeConnection, unknown, SecureRandom.SecureRandom> =>
    open(options).pipe(
      Effect.map((bridge) => connectionOf(bridge, options.principal)),
    );
};

const vendorCommand = (
  executor: Connection["executor"],
): { readonly arguments_: string; readonly variable: string } =>
  executor === EXECUTOR_IDS.codex
    ? { arguments_: "login --device-auth", variable: "CODEX_HOME" }
    : { arguments_: "auth login", variable: "CLAUDE_CONFIG_DIR" };

const directoryOf = (path: string): string =>
  path.slice(0, Math.max(1, path.lastIndexOf("/")));

/**
 * The vendor's own sign-in on the remote host, in this terminal (`ssh -t`):
 * the pinned binary writes the credential under the remote Node's account
 * root, and nothing crosses back. Codex uses its device code there.
 */
export const remoteSignInScript = (
  node: RemoteNodeRecord,
  connection: Connection,
): string | undefined => {
  const pinned = node.executors.find(
    (executor) => executor.executor === connection.executor,
  );
  if (pinned?.state !== "available" || pinned.path === undefined)
    return undefined;
  const vendor = vendorCommand(connection.executor);
  const path = [
    directoryOf(pinned.path),
    ...(pinned.interpreter === undefined
      ? []
      : [directoryOf(pinned.interpreter.path)]),
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
  ].join(":");
  const account =
    connection.configRoot.kind === "maia-managed"
      ? `${vendor.variable}=${shellQuote(connection.configRoot.path)} `
      : "";
  return `exec env PATH=${shellQuote(path)} ${account}${shellQuote(pinned.path)} ${vendor.arguments_}`;
};

/** Runs the vendor's sign-in on the host in this terminal; its exit status, 1 on a signal. */
const signInOver = (node: RemoteNodeRecord, connection: Connection) =>
  Effect.gen(function* () {
    const script = remoteSignInScript(node, connection);
    if (script === undefined)
      return yield* Effect.fail(
        unreachable(
          node.name,
          `no pinned ${connection.executor} binary is available there.`,
        ),
      );
    const handle = yield* ChildProcess.make(
      "ssh",
      sshCommandArguments({ host: node.host, script, terminal: true }),
      { stderr: "inherit", stdin: "inherit", stdout: "inherit" },
    );
    return yield* handle.exitCode.pipe(
      Effect.map(Number),
      Effect.orElseSucceed(() => 1),
    );
  });

export const remoteVendorLogin =
  (input: {
    readonly connector?: CliNodeConnector;
    readonly name: string;
    readonly profile?: string;
  }) =>
  (connection: Connection): Effect.Effect<number, unknown> =>
    Effect.gen(function* () {
      const options = yield* discoveryOptionsFor(input.profile);
      const node = yield* readRemoteNode(
        input.connector ?? connectLocalNode,
        options,
        input.name,
      );
      return yield* signInOver(node, connection);
    }).pipe(
      Effect.scoped,
      Effect.provide(Layer.merge(spawner, NodeCrypto.layer)),
    );
