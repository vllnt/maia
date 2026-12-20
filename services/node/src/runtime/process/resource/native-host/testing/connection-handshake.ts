import { Effect, FiberSet, Ref, Semaphore } from "effect";

import type { RegisteredProcessResourceLaunchRequest } from "../../contract/index.js";
import type { NativeProcessHostConnection } from "../connection/index.js";
import { makeNativeProcessHostOutput } from "../observation/index.js";
import {
  encodeProcessHostMessage,
  makeProcessHostPreparedReceipt,
  PROCESS_HOST_FRAME_HEADER_BYTES,
  type ProcessHostLease,
  type ProcessHostMessage,
  processHostMessageType,
} from "../protocol/index.js";

/** The admissions and the output buffer every fixture connection starts with. */
export const makeConnectionParts = Effect.fnUntraced(function* (
  streamLimits: RegisteredProcessResourceLaunchRequest["streamLimits"],
  fibers?: FiberSet.FiberSet,
) {
  return {
    fibers: fibers ?? (yield* FiberSet.make()),
    inputAdmission: yield* Semaphore.make(
      streamLimits.maximumPendingInputBytes,
    ),
    output: yield* makeNativeProcessHostOutput(
      streamLimits.maximumPendingOutputBytes,
    ),
    protocolAdmission: yield* Semaphore.make(1),
    terminalAdmission: yield* Semaphore.make(1),
  };
});

export type ConnectionParts = Effect.Success<
  ReturnType<typeof makeConnectionParts>
>;

type StartedBody = Extract<
  ProcessHostMessage,
  { readonly type: typeof processHostMessageType.started }
>["body"];

type HandshakeInput = {
  readonly connection: NativeProcessHostConnection;
  readonly lease?: ProcessHostLease | undefined;
  readonly nonce: Buffer;
  readonly request: RegisteredProcessResourceLaunchRequest;
  readonly started?: StartedBody;
  readonly writes: Ref.Ref<readonly Buffer[]>;
};

const prepareHelper = Effect.fnUntraced(function* (input: HandshakeInput) {
  const { connection, nonce, request, writes } = input;
  yield* connection.launch({
    body: {
      ...request,
      environment: { ["LANG"]: "C" },
      targetTriple: "darwin-arm64",
    },
    type: processHostMessageType.launch,
  });
  const [launchFrame] = yield* Ref.get(writes);
  if (launchFrame === undefined) return yield* Effect.die("missing launch");
  yield* connection.acceptChunk(
    encodeProcessHostMessage(nonce, {
      body: {
        capabilityBitmap: 1n << 3n,
        receipt: makeProcessHostPreparedReceipt(
          nonce,
          launchFrame.subarray(PROCESS_HOST_FRAME_HEADER_BYTES),
        ),
        selectedTier: request.selectedTier,
        targetTriple: "darwin-arm64",
      },
      type: processHostMessageType.prepared,
    }),
  );
});

/**
 * Drives a connection through the helper's side of the start: it takes the
 * launch, answers prepared, takes the lease when the caller passes one and the
 * start, and answers started.
 */
export const handshakeConnection = Effect.fnUntraced(function* (
  input: HandshakeInput,
) {
  const { connection, lease, nonce, started } = input;
  yield* prepareHelper(input);
  if (lease !== undefined) yield* connection.sendLease(lease);
  yield* connection.sendStart;
  yield* connection.acceptChunk(
    encodeProcessHostMessage(nonce, {
      body: started ?? { monotonicTimeNanoseconds: 1n },
      type: processHostMessageType.started,
    }),
  );
});
