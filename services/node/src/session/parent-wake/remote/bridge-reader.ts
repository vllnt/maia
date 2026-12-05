import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import type { MaiaClientError } from "@maiaos/sdk";
import {
  bridgeScript,
  type NodeBridge,
  openNodeBridge,
} from "@maiaos/sdk/node/effect";
import {
  Duration,
  Effect,
  type Layer,
  RcMap,
  type Scope,
  Stream,
} from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";

import { RemoteCommand } from "../../../remote/command/index.js";
import type { RemotePlatform } from "../../../remote/index.js";
import type {
  RemoteHostLayer,
  RemoteNodeStore,
} from "../../../remote/registry/index.js";
import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../../runtime/errors/index.js";

import {
  type RemoteChildReader,
  STREAMS_SATURATED_CODE,
  STREAMS_UNSUPPORTED_CODE,
} from "./remote.js";

/** A bridge no read used for this long closes; the next read opens one again. */
const BRIDGE_IDLE = Duration.minutes(1);
/** The most bridges this Node keeps open to other Nodes at once. */
const MAX_BRIDGES = 16;

/** How the reader reaches a registered Node: the registry, and ssh with the platform under it. */
export type BridgeReaderInput = {
  readonly hostLayer: RemoteHostLayer;
  readonly platform: Layer.Layer<RemotePlatform>;
  readonly store: Pick<RemoteNodeStore, "read">;
};

const unavailable = (node: string, message: string): NodeRuntimeError =>
  makeNodeRuntimeError(
    "transport_failed",
    `Node ${node} did not answer a read of its children: ${message}`,
    true,
  );

/** Opens the bridge `--node <name>` opens, from the Node's registry record of that name. */
const openBridge =
  (input: BridgeReaderInput) =>
  (node: string): Effect.Effect<NodeBridge, NodeRuntimeError, Scope.Scope> =>
    Effect.gen(function* () {
      const record = yield* input.store.read(node);
      if (record?.state !== "ready")
        return yield* Effect.fail(
          unavailable(node, "it is not a ready registered Node."),
        );
      return yield* Effect.gen(function* () {
        const command = yield* RemoteCommand;
        const handle = yield* command.spawn(bridgeScript(record.launcherPath));
        return yield* openNodeBridge(handle);
      }).pipe(
        Effect.mapError((error) => unavailable(node, error.message)),
        Effect.provide(input.hostLayer(record.host)),
        Effect.provide(input.platform),
      );
    });

const messageId = Effect.gen(function* () {
  const crypto = yield* SecureRandom.SecureRandom;
  return `request_${yield* Effect.orDie(crypto.uuidV4())}`;
}).pipe(Effect.provide(NodeCrypto.layer));

const makeBridges = (input: BridgeReaderInput) =>
  RcMap.make({
    capacity: MAX_BRIDGES,
    idleTimeToLive: BRIDGE_IDLE,
    lookup: openBridge(input),
  });
type Bridges = Effect.Success<ReturnType<typeof makeBridges>>;

/** One read over the Node's bridge; a read that fails closes the bridge, so the next opens a new one. */
const over =
  (bridges: Bridges) =>
  <TValue>(
    node: string,
    read: (
      bridge: NodeBridge,
      options: { readonly messageId: string },
    ) => Effect.Effect<TValue, { readonly message: string }>,
  ): Effect.Effect<TValue, NodeRuntimeError> =>
    Effect.scoped(
      Effect.gen(function* () {
        const bridge = yield* RcMap.get(bridges, node);
        return yield* read(bridge, { messageId: yield* messageId }).pipe(
          Effect.mapError((error) => unavailable(node, error.message)),
        );
      }),
    ).pipe(
      Effect.mapError((error) =>
        error instanceof NodeRuntimeError
          ? error
          : unavailable(node, "this Node holds its most bridges."),
      ),
      Effect.tapError(() => RcMap.invalidate(bridges, node)),
    );

/**
 * Why a stream failed, in the loop's terms: a bridge that streams no Session
 * and a full bridge keep their codes; any other failure keeps the Node's or
 * the SDK's code in its message.
 */
const streamFailure = (node: string, error: MaiaClientError) => {
  const code = error.remoteError?.code ?? error.code;
  if (code === STREAMS_UNSUPPORTED_CODE)
    return makeNodeRuntimeError(
      STREAMS_UNSUPPORTED_CODE,
      `Node ${node} streams no Session over its bridge: ${error.message}`,
    );
  if (code === STREAMS_SATURATED_CODE)
    return makeNodeRuntimeError(
      STREAMS_SATURATED_CODE,
      `Node ${node} holds its most streams on this bridge: ${error.message}`,
      true,
    );
  return unavailable(node, `${code}: ${error.message}`);
};

/**
 * One child's frames over its Node's bridge, which the stream holds open. A
 * failed stream drops the bridge once the bridge has closed, so a refusal of
 * one stream leaves the others and the reads on it.
 */
const followOver = (bridges: Bridges) => (node: string, sessionId: string) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const bridge = yield* RcMap.get(bridges, node);
      return bridge
        .attachSession({ sessionId }, { messageId: yield* messageId })
        .pipe(
          Stream.mapError((error) => streamFailure(node, error)),
          Stream.tapError(() =>
            Effect.flatMap(bridge.closed, (closed) =>
              closed ? RcMap.invalidate(bridges, node) : Effect.void,
            ),
          ),
        );
    }),
  ).pipe(
    Stream.mapError((error) =>
      error instanceof NodeRuntimeError
        ? error
        : unavailable(node, "this Node holds its most bridges."),
    ),
  );

/**
 * Reads children on other Nodes over one bridge per Node, kept open while
 * reads or streams use it, through the Node's own `approval.list`,
 * `session.events.list`, `turn.show` and `session.attach`.
 */
export const makeBridgeChildReader = (
  input: BridgeReaderInput,
): Effect.Effect<RemoteChildReader, never, Scope.Scope> =>
  Effect.map(makeBridges(input), (bridges): RemoteChildReader => ({
    approvals: (node, sessionId) =>
      over(bridges)(node, (bridge, options) =>
        bridge.client.listApprovals(
          { limit: 50, pendingOnly: true, sessionId },
          options,
        ),
      ),
    events: (node, { afterSessionCursor, sessionId }) =>
      over(bridges)(node, (bridge, options) =>
        bridge.client.listSessionEvents(
          { afterSessionCursor, limit: 32, sessionId },
          options,
        ),
      ),
    follow: followOver(bridges),
    turn: (node, turnId) =>
      over(bridges)(node, (bridge, options) =>
        bridge.client.showTurn({ turnId }, options),
      ),
  }));
