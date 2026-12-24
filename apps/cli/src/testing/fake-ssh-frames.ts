import { MAIA_PROTOCOL_VERSION } from "@maiaos/sdk";
import { decodeClientFrame } from "@maiaos/sdk/node/effect";
import type * as Cause from "effect/Cause";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as Latch from "effect/Latch";
import * as Spawner from "effect/process/ChildProcessSpawner";
import * as Queue from "effect/Queue";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";

import { NODE_STATUS } from "./node-status.js";

/** What a host does when `ssh` reaches it: greet as a Node, report no Node, refuse, or stay silent. */
export type FakeHost =
  | {
      /** The Node's answer to a request frame; without one, it answers `node.status` and `session.list`. */
      readonly answer?: (frame: BridgeRequestFrame) => unknown;
      /** What a subscribe answers; each call is one subscribe, in the order the host receives them. */
      readonly attach?: (subscribe: {
        readonly after?: unknown;
        readonly sessionId: string;
      }) => AttachScript;
      readonly kind: "ready";
      /** A bridge that greets `after` this long by the Effect clock, opening `waiting` as it starts to wait; at once without it. */
      readonly late?: {
        readonly after: Duration.Input;
        readonly waiting: Latch.Latch;
      };
      /** A bridge built before streams: it refuses a subscribe frame as invalid and exits 65. */
      readonly refusesSubscribe?: boolean;
      readonly status?: unknown;
      readonly version: string;
    }
  | { readonly kind: "refuse"; readonly stderr: readonly string[] | string }
  | { readonly kind: "silent" }
  | {
      readonly kind: "unavailable";
      readonly message: string;
      readonly reason: "credential_unavailable" | "node_unavailable";
    };

/** The Session frames a subscribe receives, how its stream ends, and whether the link drops after them. */
export type AttachScript = {
  readonly drop?: boolean;
  readonly end?: "completed" | "lost" | "unsubscribed";
  /** Ends the stream `failure` with this code instead of `end`. */
  readonly endCode?: string;
  readonly frames: readonly object[];
};

export type SpawnedSsh = {
  readonly args: readonly string[];
  readonly command: string;
  /** The word after `--`: the host that `ssh` must reach. */
  readonly host: string;
  /** The script the fixed bootstrap decodes and runs on the host. */
  readonly script: string;
};

type ClientFrame = NonNullable<ReturnType<typeof decodeClientFrame>>;

/** One request frame as the bridge client wrote it. */
export type BridgeRequestFrame = Extract<ClientFrame, { type: "request" }>;

/** A subscribe or unsubscribe frame as the bridge client wrote it. */
export type BridgeStreamFrame = Exclude<ClientFrame, { type: "request" }>;

export type Recorded = {
  readonly frames: BridgeRequestFrame[];
  readonly streamFrames: BridgeStreamFrame[];
};

export const encoder = new TextEncoder();
const decoder = new TextDecoder();

const frameLine = (frame: object): Uint8Array =>
  encoder.encode(`${JSON.stringify(frame)}\n`);

const greeting = (host: Extract<FakeHost, { kind: "ready" }>): Uint8Array =>
  frameLine({
    protocol: "maia.node.stdio/v1",
    status: host.status ?? NODE_STATUS,
    type: "ready",
    version: host.version,
  });

const unavailableFrame = (
  host: Extract<FakeHost, { kind: "unavailable" }>,
): Uint8Array =>
  frameLine({
    message: host.message,
    protocol: "maia.node.stdio/v1",
    reason: host.reason,
    type: "unavailable",
  });

/** The answer of a Node with no script: `node.status`, and no Sessions. */
const statusAnswer = (
  host: Extract<FakeHost, { kind: "ready" }>,
  { envelope: { payload } }: BridgeRequestFrame,
): unknown => {
  const method =
    typeof payload === "object" && payload !== null && "method" in payload
      ? payload.method
      : undefined;
  if (method === "node.status")
    return { ok: true, result: host.status ?? NODE_STATUS };
  return method === "session.list"
    ? { ok: true, result: { items: [], method: "session.list" } }
    : undefined;
};

/** The Node's response frame to a request, when it answers one. */
const replyTo = (
  host: FakeHost,
  frame: BridgeRequestFrame,
): Uint8Array | undefined => {
  if (host.kind !== "ready") return undefined;
  const answer =
    host.answer === undefined ? statusAnswer(host, frame) : host.answer(frame);
  return answer === undefined
    ? undefined
    : frameLine({
        envelope: {
          correlationId: frame.envelope.messageId,
          kind: "response",
          messageId: "response_01",
          payload: answer,
          protocolVersion: MAIA_PROTOCOL_VERSION,
        },
        type: "response",
      });
};

const failureEnd = (messageId: string, code: string): Uint8Array =>
  frameLine({ code, messageId, reason: "failure", type: "end" });

const scriptedEnd = (messageId: string, script: AttachScript): Uint8Array[] => {
  if (script.endCode !== undefined)
    return [failureEnd(messageId, script.endCode)];
  return script.end === undefined
    ? []
    : [frameLine({ messageId, reason: script.end, type: "end" })];
};

/** The bridge's frames for one subscribe: the scripted items, then the end. */
const attachReplies = (
  host: FakeHost,
  frame: Extract<BridgeStreamFrame, { type: "subscribe" }>,
): { readonly drop: boolean; readonly lines: Uint8Array[] } => {
  const messageId = String(frame.envelope.messageId);
  const parameters = frame.envelope.parameters as {
    readonly after?: unknown;
    readonly sessionId: string;
  };
  if (host.kind === "ready" && host.refusesSubscribe === true)
    return { drop: true, lines: [] };
  // Like the bridge, a coordinator's subscribe ends `role_denied`.
  if (frame.principal !== undefined)
    return { drop: false, lines: [failureEnd(messageId, "role_denied")] };
  const script = host.kind === "ready" ? host.attach?.(parameters) : undefined;
  if (script === undefined) return { drop: false, lines: [] };
  const items = script.frames.map((item) =>
    frameLine({ frame: item, messageId, type: "item" }),
  );
  const end = scriptedEnd(messageId, script);
  return { drop: script.drop === true, lines: [...items, ...end] };
};

/** Records each client frame the bridge client writes, and queues the Node's answer, if any. */
export const readFrames = (
  host: FakeHost,
  recorded: Recorded,
  replies: Queue.Queue<Uint8Array, Cause.Done>,
) =>
  Sink.forEach((chunk: Uint8Array) =>
    Effect.forEach(
      decoder
        .decode(chunk)
        .split("\n")
        .flatMap((line) => decodeClientFrame(line) ?? []),
      (frame) => {
        if (frame.type === "request") {
          recorded.frames.push(frame);
          const reply = replyTo(host, frame);
          return reply === undefined
            ? Effect.void
            : Queue.offer(replies, reply);
        }
        recorded.streamFrames.push(frame);
        if (frame.type !== "subscribe") return Effect.void;
        const { drop, lines } = attachReplies(host, frame);
        return Effect.forEach(lines, (line) => Queue.offer(replies, line), {
          discard: true,
        }).pipe(Effect.andThen(drop ? Queue.end(replies) : Effect.void));
      },
      { discard: true },
    ),
  );

/** A Node's bridge stays open after it greets; a refusal ends the output after ssh printed why. */
export const stdoutOf = (
  host: FakeHost,
  replies: Queue.Queue<Uint8Array, Cause.Done>,
) => {
  if (host.kind === "ready")
    return Stream.concat(
      host.late === undefined
        ? Stream.make(greeting(host))
        : Stream.fromEffect(
            host.late.waiting.open.pipe(
              Effect.andThen(Effect.sleep(host.late.after)),
              Effect.as(greeting(host)),
            ),
          ),
      Stream.fromQueue(replies),
    );
  if (host.kind === "unavailable")
    return Stream.concat(Stream.make(unavailableFrame(host)), Stream.never);
  return host.kind === "silent"
    ? Stream.never
    : Stream.unwrap(Effect.yieldNow.pipe(Effect.as(Stream.empty)));
};

/** A string is one line ssh printed; a list is the chunks it arrived in, as given. */
export const stderrChunks = (
  stderr: readonly string[] | string,
): Uint8Array[] =>
  (typeof stderr === "string" ? [`${stderr}\n`] : stderr).map((chunk) =>
    encoder.encode(chunk),
  );

/** ssh's own 255 for a refused host; a bridge that refused a subscribe exits 65; any other stays up. */
export const exitOf = (host: FakeHost) => {
  if (host.kind === "refuse") return Effect.succeed(Spawner.ExitCode(255));
  return host.kind === "ready" && host.refusesSubscribe === true
    ? Effect.succeed(Spawner.ExitCode(65))
    : Effect.never;
};
