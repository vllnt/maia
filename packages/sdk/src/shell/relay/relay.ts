import { Effect } from "effect";

import type { NodeChangesSubscribe } from "../../node-changes/index.js";
import type { MaiaClientError } from "../../request/index.js";
import type { SessionWatchSubscribe } from "../../session-watch/index.js";
import type { StreamRelay, StreamRelayEvent } from "../../stream/index.js";
import {
  bridgeClientError,
  isShellRefusal,
  shellBridgePolicy,
  type ShellNodeTarget,
} from "../transport/index.js";

/** The shell's stream commands, as the host's `invoke` offers them. */
export type ShellStreamInvoke = (
  command:
    | "observation_cancel"
    | "observation_subscribe"
    | "session_attach"
    | "session_detach",
  parameters: Record<string, unknown>,
) => Promise<unknown>;

/** Opens the channel the shell sends a subscription's frames on. */
export type ShellChannelOpener = (
  onEvent: (event: StreamRelayEvent) => void,
) => unknown;

/** One stream operation's pair of shell commands and the name of its ID parameter. */
type RelayCommands = {
  readonly cancel: Parameters<ShellStreamInvoke>[0];
  readonly id: "attachId" | "subscriptionId";
  readonly subscribe: Parameters<ShellStreamInvoke>[0];
};

/** The shell's pair of commands for each stream operation. */
export const SHELL_RELAYS = {
  changes: {
    cancel: "observation_cancel",
    id: "subscriptionId",
    subscribe: "observation_subscribe",
  },
  session: {
    cancel: "session_detach",
    id: "attachId",
    subscribe: "session_attach",
  },
} as const satisfies Record<string, RelayCommands>;

/** One stream operation over a host: its pair of commands, the host's command call, its channel opener and the Node it reaches. */
type RelayBridge = RelayCommands & {
  readonly invoke: ShellStreamInvoke;
  readonly openChannel: ShellChannelOpener;
  /** The shell's active Node when absent or `local`. */
  readonly target?: ShellNodeTarget | undefined;
};

/** Asks the shell to end the subscription `named`; it ends within the transport's cancellation deadline, whatever the shell answers. */
const cancellation = (bridge: RelayBridge, named: Record<string, string>) =>
  Effect.tryPromise(() => bridge.invoke(bridge.cancel, named)).pipe(
    Effect.timeout(shellBridgePolicy.cancellationDeadline),
    Effect.ignore,
  );

/**
 * What follows a subscription the shell did not admit. A reason the shell
 * declares admitted nothing, so no cancel follows: the shell's cancel ends
 * whatever subscription holds the ID, and cancelling a refused duplicate
 * would end the live one. Any other rejection may leave a relay open, so one
 * cancel goes out under the same ID. The transport's typed error follows.
 */
const refused = (error: unknown, cancel: Effect.Effect<void>) =>
  Effect.andThen(
    isShellRefusal(error) ? Effect.void : cancel,
    Effect.fail(bridgeClientError(error)),
  );

/** A subscription's parameters, naming a paired Node to the shell; the active Node needs no name. */
const targeted = (
  target: ShellNodeTarget | undefined,
  parameters: Record<string, unknown>,
) =>
  target === undefined || target === "local"
    ? parameters
    : { ...parameters, target };

/**
 * One subscription over a pair of shell commands; it answers the effect that
 * cancels it. The subscription's message ID names it; the shell adds the
 * credential, so the page never sees one. An opener that throws fails with
 * the transport's typed error before any command. A subscription the shell
 * does not admit fails as `refused` says, and the opened channel's later
 * frames reach no listener.
 */
export const subscribeThroughShell = (
  bridge: RelayBridge,
  subscribe: { readonly messageId: string },
  onEvent: (event: StreamRelayEvent) => void,
): Effect.Effect<Effect.Effect<void>, MaiaClientError> =>
  Effect.suspend(() => {
    const named = { [bridge.id]: subscribe.messageId };
    const sent = targeted(bridge.target, { ...named, subscribe });
    const channel = { refused: false };
    return Effect.try({
      catch: bridgeClientError,
      try: () =>
        bridge.openChannel((event) => {
          if (!channel.refused) onEvent(event);
        }),
    }).pipe(
      Effect.flatMap((frames) =>
        Effect.tryPromise({
          catch: (error) => error,
          try: () => bridge.invoke(bridge.subscribe, { ...sent, frames }),
        }).pipe(
          Effect.catch((error) => {
            channel.refused = true;
            return refused(error, cancellation(bridge, named));
          }),
        ),
      ),
      Effect.as(cancellation(bridge, named)),
    );
  });

/** A stream relay over one pair of shell commands: the Promise form of `subscribeThroughShell`. */
const relayOver =
  <TSubscribe extends { readonly messageId: string }>(
    bridge: RelayBridge,
  ): StreamRelay<TSubscribe> =>
  (subscribe, onEvent) =>
    Effect.runPromise(
      Effect.map(
        subscribeThroughShell(bridge, subscribe, onEvent),
        (cancel) => () => Effect.runPromise(cancel),
      ),
    );

/**
 * The shell's `observe.events` relay as the SDK's stream relay, over
 * `observation_subscribe` and `observation_cancel`. The shell admits a
 * message ID of `observation_` followed by letters and digits.
 *
 * @param invoke - The host's command call.
 * @param openChannel - Opens the channel the shell sends frames on.
 * @param target - The Node it reaches; the shell's active Node when absent.
 * @returns The relay `watchNodeChanges` runs on.
 * @example
 * watchNodeChanges(createShellStreamRelay(invoke, openChannel), { instanceId, newId });
 */
export const createShellStreamRelay = (
  invoke: ShellStreamInvoke,
  openChannel: ShellChannelOpener,
  target?: ShellNodeTarget,
): StreamRelay<NodeChangesSubscribe> =>
  relayOver({ ...SHELL_RELAYS.changes, invoke, openChannel, target });

/**
 * The shell's `session.attach` relay for one Session's items, over
 * `session_attach` and `session_detach`. The shell admits a message ID of
 * `attach_` followed by letters and digits.
 */
export const createShellSessionRelay = (
  invoke: ShellStreamInvoke,
  openChannel: ShellChannelOpener,
  target?: ShellNodeTarget,
): StreamRelay<SessionWatchSubscribe> =>
  relayOver({ ...SHELL_RELAYS.session, invoke, openChannel, target });
