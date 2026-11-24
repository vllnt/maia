import { createHash } from "node:crypto";

import * as NodeSocketServer from "@effect/platform-node-shared/NodeSocketServer";
import { it } from "@effect/vitest";
import { Context, Deferred, Effect, Fiber, Layer, Ref, Stream } from "effect";
import type { NonEmptyReadonlyArray } from "effect/Array";
import { Socket } from "effect/socket";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import {
  processResourcePolicy,
  type RegisteredProcessResourceLaunchRequest,
} from "../../contract/index.js";
import {
  NativeProcessHostAdapter,
  nativeProcessHostAdapterLayer,
  type NativeProcessHostPrepared,
} from "../index.js";
import {
  decodeProcessHostMessage,
  encodeProcessHostMessage,
  PROCESS_HOST_FRAME_HEADER_BYTES,
  PROCESS_HOST_KNOWN_CAPABILITY_BITMAP,
  PROCESS_HOST_LEASE_TOKEN_BYTES,
  PROCESS_HOST_NONCE_BYTES,
  type ProcessHostMessage,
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
const attachedReplay = (
  nonceBytes: Buffer,
  answer: {
    readonly firstFrameIndex: bigint;
    readonly stable: boolean;
    readonly stderrBytes: bigint;
    readonly stdoutBytes: bigint;
  },
) =>
  encodeProcessHostMessage(nonceBytes, {
    body: answer,
    type: processHostMessageType.attachedReplay,
  });
const stdoutFrame = (text: string) =>
  encodeProcessHostMessage(nonce, {
    body: Buffer.from(text),
    type: processHostMessageType.stdoutData,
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

/**
 * A fake helper of the release before the replay tail: it knows the classic
 * ATTACH alone and closes the connection of any other request without an answer.
 */
const previousHelper = (
  token: Buffer,
  answer: (request: Request) => Effect.Effect<void, Socket.SocketError>,
) =>
  fakeHelper(token, (call) =>
    call.attach.message.type === processHostMessageType.attach
      ? answer(call)
      : Effect.void,
  );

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
            yield* previousHelper(token, (call) =>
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
            yield* previousHelper(token, (call) =>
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

    it.effect(
      "asks for the replay tail once and reads the replayed frames from the index the helper names",
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const token = tokenFor(0x19);
            const requests = yield* Ref.make<readonly number[]>([]);
            yield* fakeHelper(token, (call) =>
              Ref.update(requests, (seen) => [
                ...seen,
                call.attach.message.type,
              ]).pipe(
                Effect.andThen(
                  call.write(
                    Buffer.concat([
                      attachedReplay(nonce, {
                        firstFrameIndex: 5n,
                        stable: true,
                        stderrBytes: 3n,
                        stdoutBytes: 7n,
                      }),
                      stdoutFrame("kept-"),
                      stdoutFrame("tail"),
                    ]),
                  ),
                ),
              ),
            );
            const attachment = yield* attachNativeProcessHost({ nonce, token });
            const output = yield* Stream.runCollect(attachment.read);
            expect({
              firstFrameIndex: attachment.firstFrameIndex,
              offsets: attachment.offsets,
              output: Buffer.concat(output).toString("hex"),
              requests: yield* Ref.get(requests),
            }).toEqual({
              firstFrameIndex: 5n,
              offsets: { stderrBytes: 3n, stdoutBytes: 7n },
              output: Buffer.concat([
                stdoutFrame("kept-"),
                stdoutFrame("tail"),
              ]).toString("hex"),
              requests: [processHostMessageType.attachReplay],
            });
          }),
        ),
    );

    it.effect(
      "reports no first frame index when the helper says its tail is not stable",
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const token = tokenFor(0x31);
            yield* fakeHelper(token, (call) =>
              call.write(
                attachedReplay(nonce, {
                  firstFrameIndex: 9n,
                  stable: false,
                  stderrBytes: 2n,
                  stdoutBytes: 4n,
                }),
              ),
            );
            const attachment = yield* attachNativeProcessHost({ nonce, token });
            expect({
              firstFrameIndex: attachment.firstFrameIndex,
              offsets: attachment.offsets,
            }).toEqual({
              firstFrameIndex: undefined,
              offsets: { stderrBytes: 2n, stdoutBytes: 4n },
            });
          }),
        ),
    );

    it.effect(
      "falls back to the classic attach when the helper closes on the replay request",
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const token = tokenFor(0x32);
            const requests = yield* Ref.make<readonly number[]>([]);
            yield* fakeHelper(token, (call) =>
              Ref.update(requests, (seen) => [
                ...seen,
                call.attach.message.type,
              ]).pipe(
                Effect.andThen(
                  call.attach.message.type === processHostMessageType.attach
                    ? call.write(attached(nonce, 7n, 3n))
                    : Effect.void,
                ),
              ),
            );
            const attachment = yield* attachNativeProcessHost({ nonce, token });
            expect({
              firstFrameIndex: attachment.firstFrameIndex,
              offsets: attachment.offsets,
              requests: yield* Ref.get(requests),
            }).toEqual({
              firstFrameIndex: undefined,
              offsets: { stderrBytes: 3n, stdoutBytes: 7n },
              requests: [
                processHostMessageType.attachReplay,
                processHostMessageType.attach,
              ],
            });
          }),
        ),
    );
  },
);

const terminalId = "terminal_adopt";

/** The launch request a Terminal's first Node kept: its last Terminal operation is 1. */
const terminalRequest: RegisteredProcessResourceLaunchRequest = {
  arguments_: ["-i"],
  environment: { ["TERM"]: "dumb" },
  executable: "/usr/bin/bash",
  interactiveTerminal: {
    columns: 80,
    generation: 1,
    nativeOperationSequence: 1,
    rows: 24,
    terminalId,
  },
  limits: {
    maximumCpuTimeMilliseconds: 60_000,
    maximumMemoryBytes: 512 * 1024 * 1024,
    maximumProcessCount: 16,
    maximumWallTimeMilliseconds: 120_000,
  },
  owner: {
    kind: "interactive-terminal",
    terminalId,
    workspaceId: "workspace_adopt",
  },
  selectedTier: "local_user_interactive_terminal",
  standardInput: "pipe",
  streamLimits: {
    maximumDataChunkBytes: 32 * 1024,
    maximumPendingInputBytes: 64 * 1024,
    maximumPendingOutputBytes: 256 * 1024,
  },
  workingDirectory: "/",
};

/** What the helper answered while the Terminal launched, as the first Node kept it. */
const keptPrepared: NativeProcessHostPrepared = {
  capabilityBitmap: PROCESS_HOST_KNOWN_CAPABILITY_BITMAP,
  selectedTier: "local_user_interactive_terminal",
  targetTriple: "linux-x64",
};

/** The adapter of a Node that starts again; an adoption opens no helper of its own. */
const restartedAdapter = Effect.gen(function* () {
  const context = yield* Layer.build(
    nativeProcessHostAdapterLayer({
      artifact: {
        basename: "maia-process-host-linux-x64",
        nodeExecutablePath: "/maia/maia-node",
        protocolVersion: 3,
        sha256: "0".repeat(64),
        targetTriple: "linux-x64",
      },
      bootstrap: { open: () => Effect.die("An adoption opens no helper.") },
    }),
  );
  return Context.get(context, NativeProcessHostAdapter);
});

/** One adoption with the record a Node kept, and the count of trees it registers. */
const adoptionAttempt = (
  token: Buffer,
  prepared: NativeProcessHostPrepared = keptPrepared,
) =>
  Effect.gen(function* () {
    const registrations = yield* Ref.make(0);
    return {
      adoption: {
        nonce,
        prepared,
        registerPrepared: () =>
          Ref.update(registrations, (count) => count + 1).pipe(
            Effect.as({ treeId: "process_adopted" }),
          ),
        request: terminalRequest,
        token,
      },
      registrations,
    };
  });

/** What the helper hears when the Node that adopted the Terminal closes its scope. */
const heardAtScopeClose = (token: Buffer, keep: boolean) =>
  Effect.scoped(
    Effect.gen(function* () {
      const heard = yield* Deferred.make<"closed" | ProcessHostMessage>();
      yield* previousHelper(token, (call) =>
        Effect.gen(function* () {
          yield* call.write(attached(nonce, 0n, 0n));
          const frames = yield* Effect.result(call.pull);
          if (frames._tag === "Failure") {
            yield* Deferred.succeed(heard, "closed");
            return;
          }
          yield* Deferred.succeed(
            heard,
            decodeProcessHostMessage(Buffer.concat(frames.success)).message,
          );
          yield* call.write(
            Buffer.concat([
              encodeProcessHostMessage(nonce, {
                body: { code: 0, signal: "none" },
                type: processHostMessageType.exit,
              }),
              encodeProcessHostMessage(nonce, {
                body: "cooperative_known_descendants_absent",
                type: processHostMessageType.cleanup,
              }),
            ]),
          );
        }),
      );
      const adapter = yield* restartedAdapter;
      const { adoption } = yield* adoptionAttempt(token);
      yield* Effect.scoped(
        Effect.gen(function* () {
          const adopted = yield* adapter.adopt(adoption);
          if (keep) yield* adopted.lease?.keep ?? Effect.void;
        }),
      );
      return yield* Deferred.await(heard);
    }),
  );

describe.skipIf(process.platform !== "linux")(
  "Adopting a Terminal from a helper that kept its tree",
  () => {
    it.effect(
      "takes the Terminal back: output goes on and control follows the last operation the first Node made",
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const token = tokenFor(0x21);
            const operation = yield* Deferred.make<ProcessHostMessage>();
            yield* previousHelper(token, (call) =>
              Effect.gen(function* () {
                yield* call.write(
                  Buffer.concat([
                    attached(nonce, 20n, 5n),
                    encodeProcessHostMessage(nonce, {
                      body: Buffer.from("tick-4\n"),
                      type: processHostMessageType.stdoutData,
                    }),
                  ]),
                );
                const received = yield* call.pull;
                yield* Deferred.succeed(
                  operation,
                  decodeProcessHostMessage(Buffer.concat(received)).message,
                );
                yield* call.write(
                  encodeProcessHostMessage(nonce, {
                    body: {
                      columns: 100,
                      generation: 1,
                      nativeOperationSequence: 2,
                      operation: "resize",
                      rows: 40,
                      terminalId,
                    },
                    type: processHostMessageType.terminalAcknowledged,
                  }),
                );
              }),
            );
            const adapter = yield* restartedAdapter;
            const { adoption, registrations } = yield* adoptionAttempt(token);
            const adopted = yield* adapter.adopt(adoption);
            const output = yield* adopted.standardOutput.pipe(
              Stream.take(1),
              Stream.runCollect,
            );
            if (adopted.terminalControl === undefined) {
              return yield* Effect.die("The adopted Terminal has no control.");
            }
            const resized = yield* adopted.terminalControl.resize({
              columns: 100,
              generation: 1,
              nativeOperationSequence: 2,
              rows: 40,
              terminalId,
            });
            expect({
              earlierOutputBytes: adopted.earlierOutputBytes,
              output: Buffer.concat(output).toString("utf8"),
              registered: yield* Ref.get(registrations),
              resized: resized.operation,
              treeId: adopted.treeId,
            }).toEqual({
              earlierOutputBytes: 25n,
              output: "tick-4\n",
              registered: 1,
              resized: "resize",
              treeId: "process_adopted",
            });
            expect(yield* Deferred.await(operation)).toMatchObject({
              body: { nativeOperationSequence: 2, terminalId },
              type: processHostMessageType.terminalResize,
            });
          }),
        ),
    );

    it.effect(
      "hands over the first frame index of the replayed tail beside the bytes of earlier output",
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const token = tokenFor(0x28);
            yield* fakeHelper(token, (call) =>
              call.write(
                Buffer.concat([
                  attachedReplay(nonce, {
                    firstFrameIndex: 3n,
                    stable: true,
                    stderrBytes: 5n,
                    stdoutBytes: 20n,
                  }),
                  stdoutFrame("tick-4\n"),
                ]),
              ),
            );
            const adapter = yield* restartedAdapter;
            const { adoption } = yield* adoptionAttempt(token);
            const adopted = yield* adapter.adopt(adoption);
            const output = yield* adopted.standardOutput.pipe(
              Stream.take(1),
              Stream.runCollect,
            );
            expect({
              earlierOutputBytes: adopted.earlierOutputBytes,
              firstFrameIndex: adopted.firstFrameIndex,
              output: Buffer.concat(output).toString("utf8"),
            }).toEqual({
              earlierOutputBytes: 25n,
              firstFrameIndex: 3n,
              output: "tick-4\n",
            });
          }),
        ),
    );

    it.effect(
      "registers nothing when no helper answers, the helper refuses, or the record does not fit the helper",
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const refusing = tokenFor(0x22);
            yield* fakeHelper(refusing, () => Effect.void);
            const connections = yield* Ref.make(0);
            const accepting = tokenFor(0x23);
            yield* previousHelper(accepting, (call) =>
              Ref.update(connections, (count) => count + 1).pipe(
                Effect.andThen(call.write(attached(nonce, 0n, 0n))),
              ),
            );
            const adapter = yield* restartedAdapter;
            const attempts = [
              yield* adoptionAttempt(tokenFor(0x24)),
              yield* adoptionAttempt(refusing),
              yield* adoptionAttempt(accepting, {
                ...keptPrepared,
                selectedTier: "vouched_runtime",
              }),
              yield* adoptionAttempt(accepting, {
                ...keptPrepared,
                targetTriple: "darwin-arm64",
              }),
            ];
            const failures = yield* Effect.all(
              attempts.map(({ adoption }) =>
                failureOf(adapter.adopt(adoption)),
              ),
            );
            const registered = yield* Effect.all(
              attempts.map(({ registrations }) => Ref.get(registrations)),
            );
            expect({
              connectedForMismatch: yield* Ref.get(connections),
              failures,
              registered,
            }).toEqual({
              connectedForMismatch: 0,
              failures: [
                "transport_failed",
                "transport_failed",
                "transport_failed",
                "transport_failed",
              ],
              registered: [0, 0, 0, 0],
            });
          }),
        ),
    );

    it.effect(
      "leaves an adopted Terminal its holder kept to the helper, which a later Node adopts again",
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const token = tokenFor(0x25);
            const attaches = yield* Ref.make(0);
            yield* previousHelper(token, (call) =>
              Ref.update(attaches, (count) => count + 1).pipe(
                Effect.andThen(call.write(attached(nonce, 0n, 0n))),
                Effect.andThen(Effect.never),
              ),
            );
            const adapter = yield* restartedAdapter;
            const { adoption } = yield* adoptionAttempt(token);
            const adoptAndKeep = Effect.scoped(
              Effect.gen(function* () {
                const adopted = yield* adapter.adopt(adoption);
                if (adopted.lease === undefined) {
                  return yield* Effect.die(
                    "The adopted Terminal has no lease.",
                  );
                }
                yield* adopted.lease.keep;
              }),
            );
            yield* adoptAndKeep;
            yield* adoptAndKeep;
            expect(yield* Ref.get(attaches)).toBe(2);
          }),
        ),
    );

    it.effect(
      "tells the helper to end the tree of an adopted Terminal its holder did not keep, when the scope closes",
      () =>
        Effect.gen(function* () {
          expect(yield* heardAtScopeClose(tokenFor(0x26), false)).toEqual({
            body: "manager_scope_closed",
            type: processHostMessageType.terminate,
          });
        }),
    );

    it.effect(
      "tells the helper nothing when the holder kept the adopted Terminal: the connection just ends",
      () =>
        Effect.gen(function* () {
          expect(yield* heardAtScopeClose(tokenFor(0x27), true)).toBe("closed");
        }),
    );
  },
);
