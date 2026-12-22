import { nextCompactId } from "@maiaos/client-core/id-generator";
import type { StreamRelayEvent } from "@maiaos/sdk";
import { Effect, Exit } from "effect";

import type { ShellBridge } from "../../connection";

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

const UTF8 = new TextEncoder();
const ackOf = (text: string) =>
  (
    UTF8.encode(text).reduce(
      (hash, byte) => Math.imul(hash ^ byte, 16_777_619),
      2_166_136_261,
    ) >>> 0
  )
    .toString(16)
    .padStart(8, "0");

const makeAckRing = () => {
  const acks: string[] = [];
  const ack = (text: string) => {
    const digest = ackOf(text);
    if (!acks.includes(digest)) acks.push(digest);
    if (acks.length > 16) acks.shift();
  };
  return { ack, acks };
};

const deliverOf =
  (context: {
    readonly ack: (text: string) => void;
    readonly channels: ReadonlyMap<number, (event: StreamRelayEvent) => void>;
    readonly documentId: string;
    readonly drop: (channelId: number) => void;
  }) =>
  (id: unknown, raw: unknown, targetDocument?: unknown): boolean => {
    if (targetDocument !== undefined && targetDocument !== context.documentId)
      return false;
    const listener =
      typeof id === "number" ? context.channels.get(id) : undefined;
    const event = listener === undefined ? undefined : decodeRelayEvent(raw);
    if (listener === undefined || event === undefined) return false;
    if (event.kind === "closed") context.drop(id as number);
    listener(event);
    if (event.kind === "frame") context.ack(event.text);
    return true;
  };

const dropOf =
  (
    channels: Map<number, (event: StreamRelayEvent) => void>,
    streams: Map<string, number>,
  ) =>
  (channelId: number) => {
    channels.delete(channelId);
    streams.forEach((held, id) => {
      if (held === channelId) streams.delete(id);
    });
  };

const attachDeliver = (
  window: object,
  context: Parameters<typeof deliverOf>[0],
) => {
  const mark = field(window, "__MAIA_SHELL__");
  if (isRecord(mark)) Reflect.set(mark, "_deliver", deliverOf(context));
};

const makeChannels = (window: object) => {
  const documentId = Effect.runSync(nextCompactId("renderer"));
  const state = { epoch: 0, nextId: 0 };
  const { ack, acks } = makeAckRing();
  const channels = new Map<number, (event: StreamRelayEvent) => void>();
  const streams = new Map<string, number>();
  const drop = dropOf(channels, streams);
  attachDeliver(window, { ack, channels, documentId, drop });
  return {
    acks,
    channels,
    drop,
    epoch: () => state.epoch,
    openChannel: (onEvent: (event: StreamRelayEvent) => void) => {
      channels.set(++state.nextId, onEvent);
      return Object.freeze({ channelId: state.nextId, documentId });
    },
    reset: () => {
      state.epoch += 1;
      acks.length = 0;
      channels.clear();
      streams.clear();
    },
    streams,
  };
};
/**
 * Whether a command forgets the active pairing, which ends every stream. An
 * unpairing of one named Node leaves the others' channels: the shell closes
 * that Node's streams one by one.
 */
const unpairsAll = (name: string, sent: Record<string, unknown>) =>
  name === "shell_unpair" && sent.nodeId === undefined;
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
      if (Exit.isSuccess(exit) && unpairsAll(name, sent)) state.reset();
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
      post({
        command: name,
        parameters,
        ...(name === "node_request" && state.acks.length > 0
          ? { relayAcks: state.acks.join(",") }
          : {}),
      }).pipe(
        Effect.flatMap(decodeReply),
        settleChannels(state, name, parameters),
      ),
    );
  return {
    command,
    openChannel: state.openChannel,
    projection: "mobile",
    request: command,
  };
};
