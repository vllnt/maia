// Provider-free fixture importing the supported built operation port.
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodeRuntime from "@effect/platform-node-shared/NodeRuntime";
import * as NodeStream from "@effect/platform-node-shared/NodeStream";
import {
  makeWorkerInputFramer,
  makeWorkerOperationChannel,
  WorkerChannelError,
  workerLineOutputLayer,
} from "@maiaos/agent/managed-worker/operation-channel";
import { Deferred, Effect, Fiber, FileSystem, Stream } from "effect";

const mode = process.argv[2];
const reportPath = process.argv[3];
const write = (line: string): Effect.Effect<void, WorkerChannelError> =>
  Effect.callback((resume) => {
    process.stdout.write(line, (error) => {
      resume(
        error
          ? Effect.fail(new WorkerChannelError("write_failed"))
          : Effect.void,
      );
    });
  });
// Keep the cooperative fixture's scoped request and cleanup sequence together.
// eslint-disable-next-line max-lines-per-function
const program = Effect.gen(function* () {
  if (
    reportPath === undefined ||
    !["cancel", "denied", "eof", "success"].includes(mode ?? "")
  )
    return yield* Effect.die("Invalid fixture arguments.");
  const fs = yield* FileSystem.FileSystem;
  const temporaryReportPath = `${reportPath}.tmp`;
  const sent = yield* Deferred.make<true>();
  const channel = yield* makeWorkerOperationChannel.pipe(
    Effect.provide(
      workerLineOutputLayer((line) =>
        write(line).pipe(
          Effect.andThen(Deferred.succeed(sent, true)),
          Effect.asVoid,
        ),
      ),
    ),
  );
  const framer = makeWorkerInputFramer();
  yield* NodeStream.fromReadable<Uint8Array, unknown>({
    evaluate: () => process.stdin,
    onError: (error) => error,
  }).pipe(
    Stream.runForEach((bytes) =>
      Effect.forEach(framer.push(bytes), (line) => channel.accept(line), {
        discard: true,
      }),
    ),
    Effect.ensuring(channel.close),
    Effect.forkScoped,
  );
  const pending = yield* Effect.forkChild(
    channel.request({ method: "session.show" }),
  );
  yield* Deferred.await(sent);
  if (mode === "cancel") {
    yield* Fiber.interrupt(pending);
    yield* fs.writeFileString(
      temporaryReportPath,
      JSON.stringify({ cancelled: (yield* Fiber.await(pending))._tag }),
    );
  } else if (mode === "eof") {
    yield* channel.close;
    yield* Effect.callback((resume) => {
      process.stdout.end(() => {
        resume(Effect.void);
      });
    });
    yield* fs.writeFileString(
      temporaryReportPath,
      JSON.stringify({ closed: (yield* Fiber.await(pending))._tag }),
    );
  } else {
    const result = yield* Fiber.join(pending);
    yield* fs.writeFileString(temporaryReportPath, JSON.stringify({ result }));
  }
  // Publish complete JSON; the parent observes existence before parsing.
  yield* fs.rename(temporaryReportPath, reportPath);
  yield* Effect.never;
}).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer));
NodeRuntime.runMain(program);
