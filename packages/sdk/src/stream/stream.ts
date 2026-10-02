/** One raw frame a platform relayed, or why the relay closed. */
export type StreamRelayEvent =
  | { readonly kind: "closed"; readonly reason: string }
  | { readonly kind: "frame"; readonly text: string };

/**
 * A platform's stream relay: it sends `subscribe` to the Node with its own
 * credential, passes each text frame to `onEvent`, and resolves to a
 * function that cancels the subscription. Tauri events, an Expo native
 * module or a WebSocket each adapt to it.
 */
export type StreamRelay<TSubscribe> = (
  subscribe: TSubscribe,
  onEvent: (event: StreamRelayEvent) => void,
) => Promise<() => Promise<void> | void>;
