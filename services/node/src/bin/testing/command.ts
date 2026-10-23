// A command run through maia-node's exit path. It leaves a socket listening,
// writes the requested JSON documents to stdout and stderr, and then fails
// with 3 (`fail` at once, `fail-async` after a yield), succeeds (`succeed`) or
// serves until a signal interrupts it (`serve`). Stderr lines `ended`,
// `serving` and `interrupted` mark its progress, and `released` follows the
// removal of the last SIGTERM listener.
import { createServer } from "node:net";

import { Effect, Fiber } from "effect";

import { runCommand } from "../exit.js";

const [mode, stdoutBytes, stderrBytes] = process.argv.slice(2);

process.on("removeListener", (event) => {
  if (event === "SIGTERM" && process.listenerCount("SIGTERM") === 0) {
    process.stderr.write("released\n");
  }
});

const writeDocument = (stream: NodeJS.WriteStream, bytes: number) => {
  if (bytes > 0) {
    stream.write(`${JSON.stringify({ padding: "x".repeat(bytes) })}\n`);
  }
};

const command = Effect.gen(function* () {
  createServer().listen(0, "127.0.0.1");
  if (mode === "fail-async") yield* Effect.yieldNow;
  writeDocument(process.stdout, Number(stdoutBytes ?? 0));
  writeDocument(process.stderr, Number(stderrBytes ?? 0));
  if (mode === "serve") {
    // Serves from a forked fiber, as maia-node's Desktop parent wrapper does.
    const serving = yield* Effect.forkChild(
      Effect.sync(() => {
        process.stderr.write("serving\n");
      }).pipe(
        Effect.andThen(Effect.never),
        Effect.onInterrupt(() =>
          Effect.sync(() => {
            process.stderr.write("interrupted\n");
          }),
        ),
      ),
    );
    return yield* Fiber.join(serving);
  }
  process.stderr.write("ended\n");
  return mode === "succeed" ? 0 : 3;
});

runCommand(command, process);
