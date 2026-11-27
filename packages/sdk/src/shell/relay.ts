import { Effect } from "effect";

import type { NodeChangesSubscribe } from "../node-changes/index.js";
import type { SessionWatchSubscribe } from "../session-watch/index.js";
import type { StreamRelay, StreamRelayEvent } from "../stream/index.js";

import { bridgeClientError } from "./transport.js";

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

/**
 * A stream relay over one pair of shell commands. The subscription's message
 * ID names it; the shell adds the credential, so the page never sees one. A
 * subscription the shell refuses rejects with the transport's typed error
 * for the shell's reason; the relay then drops the opened channel's frames
 * and asks the shell to cancel under the same ID.
 */
const relayOver =
  <TSubscribe extends { readonly messageId: string }>(
    commands: RelayCommands,
    invoke: ShellStreamInvoke,
    openChannel: ShellChannelOpener,
  ): StreamRelay<TSubscribe> =>
  (subscribe, onEvent) => {
    const named = { [commands.id]: subscribe.messageId };
    const channel = { refused: false };
    const cancel = (): Promise<void> =>
      Effect.runPromise(
        Effect.ignore(Effect.tryPromise(() => invoke(commands.cancel, named))),
      );
    const frames = openChannel((event) => {
      if (!channel.refused) onEvent(event);
    });
    return Effect.runPromise(
      Effect.tryPromise({
        catch: bridgeClientError,
        try: () => invoke(commands.subscribe, { ...named, frames, subscribe }),
      }).pipe(
        Effect.as(cancel),
        Effect.tapError(() =>
          Effect.promise(() => {
            channel.refused = true;
            return cancel();
          }),
        ),
      ),
    );
  };

/**
 * The shell's `observe.events` relay as the SDK's stream relay, over
 * `observation_subscribe` and `observation_cancel`. The shell admits a
 * message ID of `observation_` followed by letters and digits.
 *
 * @param invoke - The host's command call.
 * @param openChannel - Opens the channel the shell sends frames on.
 * @returns The relay `watchNodeChanges` runs on.
 * @example
 * watchNodeChanges(createShellStreamRelay(invoke, openChannel), { instanceId, newId });
 */
export const createShellStreamRelay = (
  invoke: ShellStreamInvoke,
  openChannel: ShellChannelOpener,
): StreamRelay<NodeChangesSubscribe> =>
  relayOver(
    {
      cancel: "observation_cancel",
      id: "subscriptionId",
      subscribe: "observation_subscribe",
    },
    invoke,
    openChannel,
  );

/**
 * The shell's `session.attach` relay for one Session's items, over
 * `session_attach` and `session_detach`. The shell admits a message ID of
 * `attach_` followed by letters and digits.
 */
export const createShellSessionRelay = (
  invoke: ShellStreamInvoke,
  openChannel: ShellChannelOpener,
): StreamRelay<SessionWatchSubscribe> =>
  relayOver(
    { cancel: "session_detach", id: "attachId", subscribe: "session_attach" },
    invoke,
    openChannel,
  );
