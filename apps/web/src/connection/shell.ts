import { CONFIRMATION_DEADLINE_MILLISECONDS } from "@maiaos/client-core/cockpit";
import { nextCompactId } from "@maiaos/client-core/id-generator";
import {
  createLocalNodeClient,
  MaiaClientError,
  type MaiaTransport,
  type RemoteNodeListResult,
} from "@maiaos/sdk";
import {
  makeSignInStatus,
  type NodeChangeSource,
  type Revocation,
} from "@maiaos/sdk/browser/effect";
import {
  createShellTransport,
  type ShellChannelOpener,
  type ShellInvoke,
  type ShellNodeTarget,
} from "@maiaos/sdk/shell";
import { createShellNodeChangeSource } from "@maiaos/sdk/shell/effect";
import { Effect, Semaphore, Stream } from "effect";

import { changeFeedOf, type ConnectionService } from "./connection";
import { makeReadGate } from "./gate";
import { LOCAL_SHELL_NODE, type NodeEntry } from "./nodes";

/**
 * The Nodes a shell reaches: its own, then each remote Node its Node lists
 * (`node.remote.list`) but a removed one. The shell relays no remote Node's
 * changes, so a remote Node's reads poll. The list keeps a Node its
 * registry does not call `ready`, which cannot serve.
 */
export const shellNodesOf = (
  listed: RemoteNodeListResult,
): readonly NodeEntry[] => [
  LOCAL_SHELL_NODE,
  ...listed.nodes
    .filter(({ state }) => state !== "removed")
    .map(({ name, state }): NodeEntry => {
      const target: ShellNodeTarget = `remote:${name}`;
      return {
        key: target,
        label: name,
        live: false,
        reachable: state === "ready",
        route: { kind: "shell", target },
      };
    }),
];

/**
 * What a shell hands the page: its command call, twice typed, and the
 * channel its streams send frames on. `request` carries the Node's
 * requests, whose answers the SDK checks; `command` carries every other
 * shell command, whose answers the page decodes. One adapter in `src/host`
 * makes both from the shell's one call; tests pass fakes.
 */
export type ShellBridge = {
  readonly command: (
    command: string,
    parameters?: Record<string, unknown>,
  ) => Promise<unknown>;
  readonly openChannel: ShellChannelOpener;
  readonly request: ShellInvoke;
};

/**
 * The most requests one page sends a shell's Node at once. The shell's
 * bridge keeps 4 in flight per Node and refuses the next as `saturated`;
 * reads, writes and status checks all share it.
 */
export const SHELL_REQUESTS_AT_ONCE = 4;

/**
 * A transport that sends at most `SHELL_REQUESTS_AT_ONCE` requests at once;
 * the rest wait their turn. A caller that gives up while it waits leaves its
 * place, and its failure reaches it unchanged.
 */
export const boundedTransport = (inner: MaiaTransport): MaiaTransport => {
  const permits = Semaphore.makeUnsafe(SHELL_REQUESTS_AT_ONCE);
  return {
    request: (envelope, options) =>
      Effect.runPromise(
        Effect.tryPromise({
          catch: (cause) => cause,
          try: (signal) => inner.request(envelope, { signal }),
        }).pipe(Semaphore.withPermit(permits)),
        options?.signal === undefined ? undefined : { signal: options.signal },
      ),
  };
};

/** A fresh request ID in the form the shell admits: `renderer_` and 32 hex digits. */
const newId = (prefix: "renderer") => Effect.runSync(nextCompactId(prefix));

const noStream = () =>
  Stream.fail(
    new MaiaClientError(
      "transport_failure",
      "A remote Node sends no changes over the shell.",
    ),
  );

/**
 * A remote Node's changes: none, at once. The shell relays the local Node's
 * changes and no other Node's, so a remote Node's screens read again at their
 * old interval (any failure falls back to it).
 */
const NO_LIVE_CHANGES: NodeChangeSource = {
  watchNodeChanges: noStream,
  watchSession: noStream,
};

/**
 * The change source of a shell's Node: the shell's relays for the local
 * Node, none for a remote one. The page sends nothing when it goes away: the
 * shell releases a page's relays when the next page loads, and a page the
 * page cache restores opens fresh ones (`makeChangeFeed`).
 */
export const shellChangeSourceOf = (
  bridge: ShellBridge,
  target: ShellNodeTarget,
): NodeChangeSource =>
  target === "local"
    ? createShellNodeChangeSource(
        bridge.command,
        bridge.openChannel,
        nextCompactId,
      )
    : NO_LIVE_CHANGES;

const stayStill = () => {
  // The shell holds the credential: the page never checks a session again.
};

/** A flag that stays false: the shell never rechecks a session, and its page shows no sign-out notice. */
const ALWAYS_FALSE: ConnectionService["reconnecting"] = {
  current: () => false,
  subscribe: () => stayStill,
};

/**
 * A shell's page holds no session of its own, and no sign-out reaches the
 * Node from here yet, so the Node never confirms one: the page stays signed
 * in. A real shell sign-out is its own roadmap row.
 */
const NOT_REVOKED: Revocation = "unconfirmed";

/**
 * The connection of a page a shell hosts (D-381): every request goes to the
 * shell's bridge, which adds the credential, so the page holds no session
 * and offers no sign-in. Its sign-in state reads `starting` until the boot
 * screen finds the Node ready, which sets it to `signed-in`; the live reads
 * start then. A remote `target` serves requests but no change stream.
 */
export const makeShellConnection = (
  bridge: ShellBridge,
  target: ShellNodeTarget = "local",
): ConnectionService => {
  const status = makeSignInStatus();
  const transport = boundedTransport(
    createShellTransport(bridge.request, {
      newId,
      ...(target === "local" ? {} : { target }),
    }),
  );
  const client = createLocalNodeClient(transport);
  const gate = makeReadGate(transport);
  return {
    changes: changeFeedOf({ client, gate, status }, () =>
      shellChangeSourceOf(bridge, target),
    ),
    client,
    forgetReads: gate.forget,
    forgetReadsOf: gate.forgetOf,
    reads: createLocalNodeClient(gate.transport),
    reconnecting: ALWAYS_FALSE,
    signInWithPaste: () => Effect.void,
    signOut: Effect.succeed(NOT_REVOKED),
    start: Effect.void,
    status,
    unconfirmedSignOut: ALWAYS_FALSE,
    writeDeadlineMillis: CONFIRMATION_DEADLINE_MILLISECONDS,
  };
};
