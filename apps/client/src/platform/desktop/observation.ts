import {
  NodeChanges,
  PresentationError,
  unavailableNodeChangesLayer,
} from "@maiaos/client-core/presentation";
import {
  MaiaClientError,
  type NodeChange,
  type StreamRelayEvent,
  watchNodeChanges,
} from "@maiaos/sdk";
import {
  createShellStreamRelay,
  type ShellChannelOpener,
} from "@maiaos/sdk/shell";
import { Channel, invoke } from "@tauri-apps/api/core";
import { Layer, Stream } from "effect";

import { nextCompactId, runEffectSync } from "../runtime/index.ts";

type Invoke = typeof invoke;

const tauriChannel: ShellChannelOpener = (onEvent) =>
  new Channel<StreamRelayEvent>(onEvent);

/** An unreadable frame is invalid; anything else means the Node went away. */
const changesError = (error: unknown): PresentationError =>
  new PresentationError(
    error instanceof MaiaClientError && error.code === "invalid_response"
      ? "invalid"
      : "offline",
  );

/**
 * The SDK watches one Node instance over its shell relay: it checks every
 * frame, resumes from the last cursor after a lost relay, and asks for a
 * resync on a gap or reset.
 */
export const makeDesktopNodeChanges = (
  bridge: Invoke,
  openChannel: ShellChannelOpener,
) => ({
  watch: (instanceId: string): Stream.Stream<NodeChange, PresentationError> =>
    Stream.fromAsyncIterable(
      watchNodeChanges(createShellStreamRelay(bridge, openChannel), {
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
