import { createHash } from "node:crypto";

import * as NodeSocketServer from "@effect/platform-node-shared/NodeSocketServer";
import { it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Stream } from "effect";
import type { NonEmptyReadonlyArray } from "effect/Array";
import { Socket } from "effect/socket";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { processResourcePolicy } from "../../contract/index.js";
import {
  decodeProcessHostMessage,
  encodeProcessHostMessage,
  PROCESS_HOST_FRAME_HEADER_BYTES,
  PROCESS_HOST_LEASE_TOKEN_BYTES,
  PROCESS_HOST_NONCE_BYTES,
  processHostMessageType,
} from "../protocol/index.js";

import { attachNativeProcessHost } from "./attach.js";

const nonce = Buffer.alloc(PROCESS_HOST_NONCE_BYTES, 0x55);
const otherNonce = Buffer.alloc(PROCESS_HOST_NONCE_BYTES, 0x56);
/** The ATTACH frame: a header and the token. */
const ATTACH_BYTES =
  PROCESS_HOST_FRAME_HEADER_BYTES + PROCESS_HOST_LEASE_TOKEN_BYTES;
/** The ATTACHED payload: the bytes written to each stream, two u64. */
const ATTACHED_PAYLOAD_BYTES = 16;
const attached = (
  nonceBytes: Buffer,
  stdoutBytes: bigint,
  stderrBytes: bigint,
) =>
  encodeProcessHostMessage(nonceBytes, {
    body: { stderrBytes, stdoutBytes },
    type: processHostMessageType.attached,
  });

/** One token for each test, so no two fake helpers share a socket name. */
const tokenFor = (id: number): Buffer =>
  Buffer.alloc(PROCESS_HOST_LEASE_TOKEN_BYTES, id);
const abstractPath = (token: Uint8Array): string =>
  `\0maia-process-host/${createHash("sha256").update(token).digest("hex")}`;

type Pull = Effect.Effect<
  NonEmptyReadonlyArray<Uint8Array>,
  Socket.SocketError
>;
type Writer = (bytes: Uint8Array) => Effect.Effect<void, Socket.SocketError>;

const readExactly = (
  pull: Pull,
  buffered: Buffer,
  length: number,
): Effect.Effect<Buffer, Socket.SocketError> =>
  buffered.byteLength >= length
    ? Effect.succeed(buffered)
    : Effect.flatMap(pull, (chunks) =>
        readExactly(pull, Buffer.concat([buffered, ...chunks]), length),
      );

type Request = {
  /** The decoded ATTACH frame the Node sent. */
  readonly attach: ReturnType<typeof decodeProcessHostMessage>;
  /** What the Node sends after the ATTACH frame. */
  readonly pull: Pull;
  readonly write: Writer;
};

/**
 * A fake helper on the abstract control socket the token names. It reads the
 * ATTACH frame, runs `answer`, and then lets go of the connection.
 */
const fakeHelper = (
  token: Buffer,
  answer: (request: Request) => Effect.Effect<void, Socket.SocketError>,
) =>
  Effect.gen(function* () {
    const server = yield* NodeSocketServer.make({ path: abstractPath(token) });
    yield* Effect.forkScoped(
      server.run((socket) =>
        Effect.scoped(
          Effect.gen(function* () {
            const pull = yield* Socket.readerBytes(socket);
            const writer = yield* socket.writer;
            const bytes = yield* readExactly(
              pull,
              Buffer.alloc(0),
              ATTACH_BYTES,
            );
            yield* answer({
              attach: decodeProcessHostMessage(bytes.subarray(0, ATTACH_BYTES)),
              pull: Effect.suspend(() => pull),
              write: (chunk) => writer.write(chunk),
            });
          }),
        ).pipe(Effect.ignore),
      ),
    );
  });

const failureOf = <TValue, TContext>(
  effect: Effect.Effect<TValue, { readonly code: string }, TContext>,
) => Effect.map(Effect.flip(effect), (error) => error.code);

describe.skipIf(process.platform !== "linux")(
  "Attaching to a helper that kept its tree",
  () => {
    it.effect(
      "proves the lease with the token and the nonce, then reads on from the helper's offsets",
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const token = tokenFor(0x11);
            const request = yield* Deferred.make<Request["attach"]>();
            const input = yield* Deferred.make<string>();
            yield* fakeHelper(token, (call) =>
              Effect.gen(function* () {
                yield* Deferred.succeed(request, call.attach);
                // The ATTACHED frame arrives in two pieces, and the first
                // bytes of the next frame ride along with the second.
                const frame = attached(nonce, 7n, 3n);
                yield* call.write(frame.subarray(0, 20));
                yield* call.write(
                  Buffer.concat([frame.subarray(20), Buffer.from("first")]),
                );
                yield* call.write(Buffer.from("-second"));
                const received = yield* call.pull;
                yield* Deferred.succeed(
                  input,
                  Buffer.concat(received).toString("utf8"),
                );
                // Letting go of the connection ends the Node's read stream.
              }),
            );
            const attachment = yield* attachNativeProcessHost({ nonce, token });
            yield* attachment.write(Buffer.from("input"));
            const output = yield* Stream.runCollect(attachment.read);
            expect({
              input: yield* Deferred.await(input),
              offsets: attachment.offsets,
              output: Buffer.concat(output).toString("utf8"),
            }).toEqual({
              input: "input",
              offsets: { stderrBytes: 3n, stdoutBytes: 7n },
              output: "first-second",
            });
            const sent = yield* Deferred.await(request);
            expect(sent.nonce).toEqual(nonce);
            expect(sent.message).toEqual({
              body: { token },
              type: processHostMessageType.attach,
            });
          }),
        ),
    );

    it.effect(
      "says only that it was refused when the helper closes without answering",
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const token = tokenFor(0x12);
            yield* fakeHelper(token, () => Effect.void);
            expect(
              yield* failureOf(attachNativeProcessHost({ nonce, token })),
            ).toBe("transport_failed");
          }),
        ),
    );

    it.effect("refuses an answer that is not ATTACHED for this launch", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const wrongNonce = tokenFor(0x13);
          yield* fakeHelper(wrongNonce, (call) =>
            call.write(attached(otherNonce, 1n, 1n)),
          );
          const notAttached = tokenFor(0x14);
          yield* fakeHelper(notAttached, (call) =>
            // A whole frame of the ATTACHED length that carries output.
            call.write(
              encodeProcessHostMessage(nonce, {
                body: Buffer.alloc(ATTACHED_PAYLOAD_BYTES, 0x61),
                type: processHostMessageType.stdoutData,
              }),
            ),
          );
          const garbage = tokenFor(0x15);
          yield* fakeHelper(garbage, (call) =>
            call.write(Buffer.alloc(ATTACH_BYTES, 0x99)),
          );
          const results = yield* Effect.all([
            failureOf(attachNativeProcessHost({ nonce, token: wrongNonce })),
            failureOf(attachNativeProcessHost({ nonce, token: notAttached })),
            failureOf(attachNativeProcessHost({ nonce, token: garbage })),
          ]);
          expect(results).toEqual([
            "transport_failed",
            "transport_failed",
            "transport_failed",
          ]);
        }),
      ),
    );

    it.effect("fails when no helper listens for the token", () =>
      Effect.scoped(
        Effect.gen(function* () {
          expect(
            yield* failureOf(
              attachNativeProcessHost({ nonce, token: tokenFor(0x16) }),
            ),
          ).toBe("transport_failed");
        }),
      ),
    );

    it.effect(
      "gives up when the helper stays silent for the launch deadline and lets go of the connection",
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const token = tokenFor(0x17);
            const asked = yield* Deferred.make<true>();
            const letGo = yield* Deferred.make<true>();
            yield* fakeHelper(token, (call) =>
              Deferred.succeed(asked, true).pipe(
                Effect.andThen(call.pull),
                Effect.ignore,
                Effect.ensuring(Deferred.succeed(letGo, true)),
              ),
            );
            const attaching = yield* Effect.forkChild(
              failureOf(attachNativeProcessHost({ nonce, token })),
              { startImmediately: true },
            );
            yield* Deferred.await(asked);
            yield* TestClock.adjust(
              processResourcePolicy.launchAcknowledgementDeadline,
            );
            expect(yield* Fiber.join(attaching)).toBe("deadline_exceeded");
            // The caller's scope is still open: the failed attempt closed its own connection.
            yield* Deferred.await(letGo);
          }),
        ),
    );

    it.effect("closes the connection when its scope closes", () =>
      Effect.gen(function* () {
        const token = tokenFor(0x18);
        const ended = yield* Deferred.make<true>();
        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* fakeHelper(token, (call) =>
              call
                .write(attached(nonce, 0n, 0n))
                .pipe(
                  Effect.andThen(call.pull),
                  Effect.ignore,
                  Effect.ensuring(Deferred.succeed(ended, true)),
                ),
            );
            yield* Effect.scoped(attachNativeProcessHost({ nonce, token }));
            yield* Deferred.await(ended);
          }),
        );
      }),
    );
  },
);
