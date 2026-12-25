import {
  MAX_TURN_ATTACHMENT_BYTES,
  MAX_TURN_INPUT_BYTES,
} from "@maiaos/protocol";
import { Effect, Option, Queue, Stream } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import type {
  ManagedOrdinaryProcess,
  ManagedProcess,
  ManagedProcessInput,
} from "../../../runtime/process/resource/contract/index.js";

import { CodexJsonLineTransport } from "./json-line-transport.js";

const maximumCodexInputRecords = 64;

/**
 * The bytes the transport's input queue holds before the writer hands them to
 * the process. It fits one `turn/start` carrying the largest turn the Node
 * admits, with headroom for the records around it: the text and attachments at
 * their caps, each byte at most 6 once JSON escapes it (`\u0001`).
 */
const maximumQueuedCodexInputBytes =
  6 * (MAX_TURN_INPUT_BYTES + MAX_TURN_ATTACHMENT_BYTES) + 64 * 1024;

type CodexInputState = { pendingBytes: number; released: boolean };

const missingCodexInput = () =>
  Effect.fail(
    makeNodeRuntimeError(
      "transport_failed",
      "The managed Codex process did not expose bounded standard input.",
    ),
  );

const offerCodexInput = (
  pendingInput: Queue.Queue<Uint8Array>,
  state: CodexInputState,
  bytes: Uint8Array,
): boolean => {
  if (
    state.released ||
    state.pendingBytes + bytes.byteLength > maximumQueuedCodexInputBytes
  ) {
    return false;
  }
  state.pendingBytes += bytes.byteLength;
  if (Queue.offerUnsafe(pendingInput, bytes)) return true;
  state.pendingBytes -= bytes.byteLength;
  return false;
};

const acceptRuntimeFailure = (
  transport: CodexJsonLineTransport,
  failure?: NodeRuntimeError,
) =>
  Effect.sync(() => transport.acceptRuntimeFailure()).pipe(
    Effect.flatMap((first) =>
      first && failure !== undefined
        ? Effect.logWarning(
            "maia.node.codex_transport_failed",
            new Map<string, unknown>([
              ["failureCode", failure.code],
              ["failureMessage", failure.message],
            ]),
          )
        : Effect.void,
    ),
  );

const runCodexInputWriter = (context: {
  readonly input: ManagedProcessInput;
  readonly pendingInput: Queue.Queue<Uint8Array>;
  readonly state: CodexInputState;
  readonly transport: CodexJsonLineTransport;
}) =>
  Effect.forever(
    Queue.take(context.pendingInput).pipe(
      Effect.flatMap((bytes) =>
        context.input.write(bytes).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              context.state.pendingBytes -= bytes.byteLength;
            }),
          ),
        ),
      ),
    ),
  ).pipe(
    Effect.catch((error) => acceptRuntimeFailure(context.transport, error)),
  );

const consumeCodexOutput = (
  stream: ManagedProcess["standardOutput"],
  accept: (bytes: Uint8Array) => void,
  transport: CodexJsonLineTransport,
) =>
  Stream.runForEach(stream, (bytes) =>
    Effect.sync(() => {
      accept(bytes);
    }),
  ).pipe(Effect.catch((error) => acceptRuntimeFailure(transport, error)));

const consumeCodexStdout = (
  process_: ManagedProcess,
  transport: CodexJsonLineTransport,
) =>
  consumeCodexOutput(
    process_.standardOutput,
    (bytes) => {
      transport.acceptStdout(bytes);
    },
    transport,
  );

const consumeCodexStderr = (
  process_: ManagedProcess,
  transport: CodexJsonLineTransport,
) =>
  consumeCodexOutput(
    process_.standardError,
    (bytes) => {
      transport.acceptStderr(bytes);
    },
    transport,
  );

/** How long closed output waits for the exit, so the failure can say how Codex ended. */
const EXIT_REPORT_GRACE = "1 second";

const superviseCodexOutput = (
  process_: ManagedProcess,
  transport: CodexJsonLineTransport,
) =>
  Effect.all(
    [
      consumeCodexStdout(process_, transport),
      consumeCodexStderr(process_, transport),
    ],
    { concurrency: 2, discard: true },
  ).pipe(
    Effect.matchEffect({
      onFailure: (error) => acceptRuntimeFailure(transport, error),
      onSuccess: () =>
        process_.exit.pipe(
          Effect.timeoutOption(EXIT_REPORT_GRACE),
          Effect.option,
          Effect.map((exit) =>
            Option.flatten(exit).pipe(Option.getOrUndefined),
          ),
          Effect.flatMap((exit) =>
            Effect.sync(() => {
              transport.acceptRuntimeExit(exit);
            }),
          ),
        ),
    }),
  );

const superviseCodexExit = (
  process_: ManagedProcess,
  transport: CodexJsonLineTransport,
) =>
  process_.exit.pipe(
    Effect.matchEffect({
      onFailure: (error) => acceptRuntimeFailure(transport, error),
      onSuccess: (exit) =>
        exit.state === "failed" && exit.hostFailure !== undefined
          ? acceptRuntimeFailure(
              transport,
              makeNodeRuntimeError(
                "transport_failed",
                `The Codex process host reported ${exit.hostFailure.phase}/${exit.hostFailure.code}: ${exit.hostFailure.diagnostic}.`,
              ),
            )
          : Effect.sync(() => {
              transport.acceptRuntimeExit(exit);
            }),
    }),
  );

/** The JSON-line transport over one managed Codex process's streams. */
export const makeCodexTransport = Effect.fn("CodexTransport.make")(function* (
  process_: ManagedOrdinaryProcess,
) {
  const input = process_.standardInput;
  if (input === undefined) return yield* missingCodexInput();
  const pendingInput = yield* Queue.bounded<Uint8Array>(
    maximumCodexInputRecords,
  );
  const state: CodexInputState = { pendingBytes: 0, released: false };
  const transport = new CodexJsonLineTransport((bytes) =>
    offerCodexInput(pendingInput, state, bytes),
  );
  yield* Effect.forkScoped(
    runCodexInputWriter({ input, pendingInput, state, transport }),
  );
  yield* Effect.forkScoped(superviseCodexOutput(process_, transport));
  yield* Effect.forkScoped(superviseCodexExit(process_, transport));
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      state.released = true;
      transport.release();
    }).pipe(Effect.andThen(Queue.shutdown(pendingInput))),
  );
  return transport;
});
