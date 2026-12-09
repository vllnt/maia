import type { StreamRelayEvent } from "@maiaos/sdk";
import { Effect, Exit } from "effect";

import type { ShellBridge } from "../connection";

/** The native message handler a shell that sets `__MAIA_SHELL__` registers for the page. */
const HANDLER = "maiaShell";

const STREAM_KEYS: Readonly<Record<string, string>> = {
  ["observation_cancel"]: "subscriptionId",
  ["observation_subscribe"]: "subscriptionId",
  ["session_attach"]: "attachId",
  ["session_detach"]: "attachId",
};

const isRecord = (value: unknown): value is object =>
  typeof value === "object" && value !== null;

const field = (value: unknown, name: string): unknown =>
  isRecord(value) ? Reflect.get(value, name) : undefined;

const unreadable = () => new Error("The shell's answer was unreadable.");

const refusalOf = (error: unknown): Error => {
  const reason = field(error, "reason");
  const message = field(error, "message");
  return typeof reason === "string"
    ? Object.assign(new Error(typeof message === "string" ? message : reason), {
        reason,
      })
    : unreadable();
};

const decodeReply = (reply: unknown): Effect.Effect<unknown, Error> => {
  const ok = field(reply, "ok");
  if (ok === true) return Effect.succeed(field(reply, "value"));
  return Effect.fail(
    ok === false ? refusalOf(field(reply, "error")) : unreadable(),
  );
};

export const answerOf = (reply: unknown): Promise<unknown> =>
  Effect.runPromise(decodeReply(reply));

const postEffectOf = (window: object) => {
  const handler = field(
    field(field(window, "webkit"), "messageHandlers"),
    HANDLER,
  );
  const post = field(handler, "postMessage");
  return typeof post === "function"
    ? (body: unknown) =>
        Effect.tryPromise({
          catch: (error) => error,
          try: () => Promise.resolve(Reflect.apply(post, handler, [body])),
        })
    : () => Effect.fail(unreadable());
};

const decodeRelayEvent = (value: unknown): StreamRelayEvent | undefined => {
  const kind = field(value, "kind");
  const text = field(value, "text");
  if (kind === "frame" && typeof text === "string") return { kind, text };
  const reason = field(value, "reason");
  if (kind === "closed" && typeof reason === "string") return { kind, reason };
  return undefined;
};
const channelIdOf = ({ clicks, frames }: Record<string, unknown>) => {
  const id = field(frames, "channelId") ?? field(clicks, "channelId");
  return typeof id === "number" ? id : undefined;
};
const streamIdOf = (name: string, parameters: Record<string, unknown>) => {
  const value = parameters[STREAM_KEYS[name] ?? ""];
  return typeof value === "string" ? value : undefined;
};

const makeChannels = (window: object) => {
  let nextId = 0;
  const channels = new Map<number, (event: StreamRelayEvent) => void>();
  const streams = new Map<string, number>();
  const drop = (channelId: number) => {
    channels.delete(channelId);
    streams.forEach((held, id) => {
      if (held === channelId) streams.delete(id);
    });
  };
  const mark = field(window, "__MAIA_SHELL__");
  if (isRecord(mark)) {
    Reflect.set(mark, "_deliver", (id: unknown, raw: unknown): boolean => {
      const listener = typeof id === "number" ? channels.get(id) : undefined;
      const event = listener === undefined ? undefined : decodeRelayEvent(raw);
      if (listener === undefined || event === undefined) return false;
      if (event.kind === "closed") drop(id as number);
      listener(event);
      return true;
    });
  }
  const openChannel = (onEvent: (event: StreamRelayEvent) => void) => {
    nextId += 1;
    channels.set(nextId, onEvent);
    return Object.freeze({ channelId: nextId });
  };
  return { channels, drop, openChannel, streams };
};

const settleChannels = (
  state: ReturnType<typeof makeChannels>,
  name: string,
  sent: Record<string, unknown>,
) =>
  Effect.onExit((exit) =>
    Effect.sync(() => {
      const channelId = channelIdOf(sent);
      const streamId = streamIdOf(name, sent);
      if (Exit.isSuccess(exit)) {
        if (name === "shell_unpair") {
          state.channels.clear();
          state.streams.clear();
        } else if (streamId !== undefined && channelId !== undefined)
          state.streams.set(streamId, channelId);
      } else if (channelId !== undefined) state.drop(channelId);
      const cancelling =
        name === "observation_cancel" || name === "session_detach";
      if (cancelling && streamId !== undefined) {
        const held = state.streams.get(streamId);
        state.streams.delete(streamId);
        if (held !== undefined) state.channels.delete(held);
      }
    }),
  );

/** The native message-handler shell bridge (D-381) with channel-delivered stream relays. */
export const messageBridgeOf = (window: object): ShellBridge => {
  const post = postEffectOf(window);
  const state = makeChannels(window);
  const command = (name: string, parameters: Record<string, unknown> = {}) =>
    Effect.runPromise(
      post({ command: name, parameters }).pipe(
        Effect.flatMap(decodeReply),
        settleChannels(state, name, parameters),
      ),
    );
  return { command, openChannel: state.openChannel, request: command };
};
