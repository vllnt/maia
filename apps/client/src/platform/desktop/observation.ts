import {
  NodeChanges,
  PresentationError,
  unavailableNodeChangesLayer,
} from "@maiaos/client-core/presentation";
import {
  MaiaClientError,
  type NodeChange,
  type NodeChangesSubscribe,
  type StreamRelay,
  type StreamRelayEvent,
  watchNodeChanges,
} from "@maiaos/sdk";
import { Channel, invoke } from "@tauri-apps/api/core";
import { Effect, Layer, Stream } from "effect";

import {
  nextCompactId,
  runEffectPromise,
  runEffectSync,
} from "../runtime/index.ts";

type Invoke = typeof invoke;
/** Opens the channel the native relay sends frames on. */
type OpenChannel = (onEvent: (event: StreamRelayEvent) => void) => unknown;

const tauriChannel: OpenChannel = (onEvent) =>
  new Channel<StreamRelayEvent>(onEvent);

/**
 * The native `observe.events` relay as the SDK's stream relay. The
 * subscription's message ID names it; the native side adds the credential,
 * so the renderer never sees one.
 */
export const makeObservationRelay =
  (
    bridge: Invoke,
    openChannel: OpenChannel,
  ): StreamRelay<NodeChangesSubscribe> =>
  (subscribe, onEvent) => {
    const subscriptionId = subscribe.messageId;
    const cancel = () =>
      runEffectPromise(
        Effect.ignore(
          Effect.tryPromise(() =>
            bridge("observation_cancel", { subscriptionId }),
          ),
        ),
      );
    return runEffectPromise(
      Effect.as(
        Effect.tryPromise(() =>
          bridge("observation_subscribe", {
            frames: openChannel(onEvent),
            subscribe,
            subscriptionId,
          }),
        ),
        cancel,
      ),
    );
  };

/** An unreadable frame is invalid; anything else means the Node went away. */
const changesError = (error: unknown): PresentationError =>
  new PresentationError(
    error instanceof MaiaClientError && error.code === "invalid_response"
      ? "invalid"
      : "offline",
  );

/**
 * The SDK watches one Node instance over the relay: it checks every frame,
 * resumes from the last cursor after a lost relay, and asks for a resync on
 * a gap or reset.
 */
export const makeDesktopNodeChanges = (
  bridge: Invoke,
  openChannel: OpenChannel,
) => ({
  watch: (instanceId: string): Stream.Stream<NodeChange, PresentationError> =>
    Stream.fromAsyncIterable(
      watchNodeChanges(makeObservationRelay(bridge, openChannel), {
        instanceId,
        newId: () => runEffectSync(nextCompactId("observation")),
      }),
      changesError,
    ),
});

export const createDesktopNodeChangesLayer = () =>
  "__TAURI_INTERNALS__" in globalThis
    ? Layer.succeed(NodeChanges, makeDesktopNodeChanges(invoke, tauriChannel))
    : unavailableNodeChangesLayer;
