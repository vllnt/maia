import { Socket } from "node:net";

import * as NodeRuntime from "@effect/platform-node-shared/NodeRuntime";
import { Effect } from "effect";

import {
  BootstrapConfirmationReader,
  makeNodeBootstrapConfirmationStream,
} from "../bootstrap-confirmation-reader.js";

// Test entry point: the parent intentionally supplies the fourth stdio pipe.
const program = Effect.gen(function* () {
  const socket = yield* Effect.try({
    catch: () => new Error("bootstrap_channel_invalid"),
    try: () => new Socket({ fd: 3, readable: true, writable: false }),
  });
  const stream = makeNodeBootstrapConfirmationStream(socket);
  return yield* Effect.gen(function* () {
    const reader = yield* BootstrapConfirmationReader;
    // Let runMain install its signal handlers before announcing readiness.
    yield* Effect.yieldNow;
    yield* Effect.sync(() => process.stdout.write("ready\n"));
    yield* reader.read({
      commandId: "command_bootstrap_01",
      inputDigest: `sha256:${"a".repeat(64)}`,
      nodeEpoch: "epoch_01",
      previewId: "preview_01",
    });
    return "accepted";
  }).pipe(
    Effect.provide(
      BootstrapConfirmationReader.layer({
        ...stream,
        close: stream.close.pipe(
          Effect.andThen(Effect.sync(() => process.stdout.write("closed\n"))),
        ),
      }),
    ),
  );
}).pipe(
  // eslint-disable-next-line unicorn/prefer-top-level-await -- Effect error recovery, not a Promise chain.
  Effect.catch(() => Effect.succeed("rejected")),
  Effect.flatMap((outcome) =>
    Effect.sync(() => process.stdout.write(`${outcome}\n`)),
  ),
  Effect.scoped,
);

NodeRuntime.runMain(program);
