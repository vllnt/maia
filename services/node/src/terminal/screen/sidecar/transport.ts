import { type Cause, Effect, Exit, Queue, Scope, Stream } from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";

import {
  consumeChunk,
  type LineBuffer,
  type LineOutcome,
} from "./line-buffer.js";
import {
  MAX_SCREEN_REQUEST_BYTES,
  type ScreenSidecarRequest,
  type ScreenSidecarSnapshot,
} from "./protocol.js";
import { parseReply, takeReply } from "./reply.js";
import { encoder, transport } from "./wire.js";

export const sendSidecarRequest = (
  stdin: Queue.Queue<Uint8Array, Cause.Done>,
  replies: Queue.Queue<LineOutcome>,
  request: ScreenSidecarRequest,
): Effect.Effect<ScreenSidecarSnapshot | undefined, NodeRuntimeError> => {
  const payload = encoder.encode(`${JSON.stringify(request)}\n`);
  if (payload.byteLength > MAX_SCREEN_REQUEST_BYTES + 1) {
    return Effect.fail(
      makeNodeRuntimeError(
        "frame_invalid",
        "Screen request exceeds 512 KiB.",
        false,
      ),
    );
  }
  return Queue.offer(stdin, payload).pipe(
    Effect.mapError(() => transport("The maia-screen stdin stream is closed.")),
    Effect.andThen(takeReply(replies)),
    Effect.flatMap((text) => parseReply(text, request.op === "snapshot")),
  );
};

export const pumpStdout = (
  stdout: Stream.Stream<Uint8Array, unknown>,
  replies: Queue.Queue<LineOutcome>,
) =>
  Effect.suspend(() => {
    const buffer: LineBuffer = { failed: false, parts: [], total: 0 };
    return stdout.pipe(
      Stream.runForEach((chunk) =>
        consumeChunk(buffer, replies, { chunk, start: 0 }),
      ),
      Effect.catch(() => Effect.void),
      Effect.ensuring(Queue.offer(replies, { kind: "eof" })),
    );
  });

export const spawnInScope = (
  spawner: ChildProcessSpawner["Service"],
  binary: string,
  input: {
    readonly childScope: Scope.Closeable;
    readonly stdin: Queue.Queue<Uint8Array, Cause.Done>;
  },
) =>
  spawner
    .spawn(
      ChildProcess.make(binary, [], {
        extendEnv: false,
        forceKillAfter: "1 second",
        stderr: "ignore",
        stdin: Stream.fromQueue(input.stdin),
        stdout: "pipe",
      }),
    )
    .pipe(
      Scope.provide(input.childScope),
      Effect.mapError(() =>
        transport("Could not spawn the maia-screen sidecar process."),
      ),
      Effect.onExit((exit) =>
        Exit.isFailure(exit)
          ? Scope.close(input.childScope, Exit.void)
          : Effect.void,
      ),
    );
