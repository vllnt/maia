import { nextCompactId } from "@maiaos/client-core/id-generator";
import type { StreamRelayEvent } from "@maiaos/sdk";
import { Effect, Exit } from "effect";

import type { ShellBridge } from "../connection";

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
    "maiaShell",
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

const deliverOf =
  (
    documentId: string,
    channels: ReadonlyMap<number, (event: StreamRelayEvent) => void>,
    drop: (channelId: number) => void,
  ) =>
  (id: unknown, raw: unknown, targetDocument?: unknown): boolean => {
    if (typeof targetDocument === "string" && targetDocument !== documentId)
      return false;
    const listener = typeof id === "number" ? channels.get(id) : undefined;
    const event = listener === undefined ? undefined : decodeRelayEvent(raw);
    if (listener === undefined || event === undefined) return false;
    if (event.kind === "closed") drop(id as number);
    listener(event);
    return true;
  };

const makeChannels = (window: object) => {
  const documentId = Effect.runSync(nextCompactId("renderer"));
  let epoch = 0;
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
  if (isRecord(mark))
    Reflect.set(mark, "_deliver", deliverOf(documentId, channels, drop));
  const openChannel = (onEvent: (event: StreamRelayEvent) => void) => {
    channels.set(++nextId, onEvent);
    return Object.freeze({ channelId: nextId, documentId });
  };
  const reset = () => {
    epoch += 1;
    channels.clear();
    streams.clear();
  };
  return { channels, drop, epoch: () => epoch, openChannel, reset, streams };
};
const settleChannels = (
  state: ReturnType<typeof makeChannels>,
  name: string,
  sent: Record<string, unknown>,
) => {
  const openedAt = state.epoch();
  return Effect.onExit((exit) =>
    Effect.sync(() => {
      const channelId = channelIdOf(sent);
      const streamId = streamIdOf(name, sent);
      const live =
        Exit.isSuccess(exit) &&
        state.epoch() === openedAt &&
        channelId !== undefined &&
        state.channels.has(channelId);
      if (Exit.isSuccess(exit) && name === "shell_unpair") state.reset();
      else if (live && streamId !== undefined)
        state.streams.set(streamId, channelId);
      else if (channelId !== undefined) state.drop(channelId);
      if (
        (name === "observation_cancel" || name === "session_detach") &&
        streamId !== undefined
      ) {
        const held = state.streams.get(streamId);
        state.streams.delete(streamId);
        if (held !== undefined) state.channels.delete(held);
      }
    }),
  );
};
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
