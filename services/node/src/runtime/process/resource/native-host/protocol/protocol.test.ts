import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { ProcessHostProtocolSequence } from "../sequence/index.js";

import {
  decodeProcessHostLaunchPayload,
  encodeProcessHostLaunchPayload,
} from "./launch.js";
import {
  decodeProcessHostFrame,
  decodeProcessHostMessage,
  encodeProcessHostFrame,
  encodeProcessHostMessage,
  makeProcessHostPreparedReceipt,
  PROCESS_HOST_FRAME_HEADER_BYTES,
  PROCESS_HOST_KNOWN_CAPABILITY_BITMAP,
  PROCESS_HOST_LEASE_TOKEN_BYTES,
  PROCESS_HOST_MAX_CONTROL_MESSAGES,
  PROCESS_HOST_MAX_PAYLOAD_BYTES,
  PROCESS_HOST_NONCE_BYTES,
  PROCESS_HOST_PROTOCOL_MAGIC,
  PROCESS_HOST_PROTOCOL_VERSION,
  processHostCapabilityBit,
  type ProcessHostLaunchPayload,
  type ProcessHostMessage,
  processHostMessageType,
} from "./protocol.js";

const nonce = Buffer.alloc(PROCESS_HOST_NONCE_BYTES, 90);
const nullExitCode: null = JSON.parse("null");
const vouchedCapabilityBitmap =
  PROCESS_HOST_KNOWN_CAPABILITY_BITMAP &
  ~(
    processHostCapabilityBit.survivorCleanup |
    processHostCapabilityBit.targetCpuTimeLimit |
    processHostCapabilityBit.targetMemoryLimit |
    processHostCapabilityBit.targetProcessCountLimit
  );

const launch = (
  override: Partial<ProcessHostLaunchPayload> = {},
): ProcessHostLaunchPayload => ({
  arguments_: ["status", "", "é"],
  environment: { ["LANG"]: "C.UTF-8", ["MAIA_TEST"]: "yes" },
  executable: "/usr/bin/git",
  limits: {
    maximumCpuTimeMilliseconds: 60_000,
    maximumMemoryBytes: 512 * 1024 * 1024,
    maximumProcessCount: 8,
    maximumWallTimeMilliseconds: 120_000,
  },
  selectedTier: "vouched_runtime",
  standardInput: "pipe",
  streamLimits: {
    maximumDataChunkBytes: 16 * 1024,
    maximumPendingInputBytes: 64 * 1024,
    maximumPendingOutputBytes: 256 * 1024,
  },
  targetTriple: "darwin-arm64",
  workingDirectory: "/private/tmp/repository",
  ...override,
});

const available = (value: bigint) => ({ state: "available", value }) as const;
const unavailable = (reason: "not_exposed" | "process_churn") =>
  ({ reason, state: "unavailable" }) as const;

const snapshotMetrics = () => ({
  cpuTimeMilliseconds: available(12n),
  fileDescriptorCount: available(4n),
  ioReadBytes: available(20n),
  ioWriteBytes: available(30n),
  memoryBytes: unavailable("not_exposed"),
  observedPeakRssBytes: available(120n),
  processCount: unavailable("process_churn"),
  rssBytes: available(100n),
  wallTimeMilliseconds: available(50n),
});

const unavailableSnapshotMetrics = () => ({
  cpuTimeMilliseconds: unavailable("not_exposed"),
  fileDescriptorCount: unavailable("not_exposed"),
  ioReadBytes: unavailable("not_exposed"),
  ioWriteBytes: unavailable("not_exposed"),
  memoryBytes: unavailable("not_exposed"),
  observedPeakRssBytes: unavailable("not_exposed"),
  processCount: unavailable("not_exposed"),
  rssBytes: unavailable("not_exposed"),
  wallTimeMilliseconds: unavailable("not_exposed"),
});

const messages = (): readonly ProcessHostMessage[] => [
  { body: launch(), type: processHostMessageType.launch },
  { type: processHostMessageType.start },
  { body: Buffer.from("input"), type: processHostMessageType.stdinData },
  { type: processHostMessageType.stdinClose },
  { body: "wall_time_limit", type: processHostMessageType.terminate },
  {
    body: {
      capabilityBitmap: vouchedCapabilityBitmap,
      receipt: Buffer.alloc(PROCESS_HOST_NONCE_BYTES, 0x11),
      selectedTier: "vouched_runtime",
      targetTriple: "darwin-arm64",
    },
    type: processHostMessageType.prepared,
  },
  {
    body: { monotonicTimeNanoseconds: 123_456_789n },
    type: processHostMessageType.started,
  },
  { body: Buffer.from("out"), type: processHostMessageType.stdoutData },
  { body: Buffer.from("err"), type: processHostMessageType.stderrData },
  {
    body: {
      capabilityBitmap: vouchedCapabilityBitmap,
      host: snapshotMetrics(),
      target: snapshotMetrics(),
    },
    type: processHostMessageType.snapshot,
  },
  {
    body: { code: nullExitCode, signal: "sigterm" },
    type: processHostMessageType.exit,
  },
  {
    body: { code: 4_294_967_295, signal: "none" },
    type: processHostMessageType.exit,
  },
  {
    body: {
      code: "resource_exhausted",
      diagnostic: "output saturated",
      phase: "run",
    },
    type: processHostMessageType.failed,
  },
  { body: "cooperative_group_complete", type: processHostMessageType.cleanup },
  {
    body: "cooperative_known_descendants_absent",
    type: processHostMessageType.cleanup,
  },
];

const expectProtocolReason = (run: () => unknown, reason: string): void => {
  expect(run).toThrow(
    expect.objectContaining({ name: "ProcessHostProtocolError", reason }),
  );
};

const encodedFrame = (message: ProcessHostMessage): Buffer =>
  encodeProcessHostMessage(nonce, message);

const encodeLaunchFrame = (payload: ProcessHostLaunchPayload) => () =>
  encodedFrame({ body: payload, type: processHostMessageType.launch });

const messageAt = (index: number): ProcessHostMessage => {
  const message = messages()[index];
  if (message === undefined) throw new TypeError("Missing protocol fixture.");
  return message;
};

const preparedForLaunch = (launchFrame: Buffer) => {
  const fixture = messageAt(5);
  if (fixture.type !== processHostMessageType.prepared) {
    throw new TypeError("Prepared fixture has the wrong type.");
  }
  const { payload } = decodeProcessHostFrame(launchFrame);
  return {
    ...fixture,
    body: {
      ...fixture.body,
      receipt: makeProcessHostPreparedReceipt(nonce, payload),
    },
  };
};

const startRunningSequence = (): ProcessHostProtocolSequence => {
  const sequence = new ProcessHostProtocolSequence(nonce);
  const launchFrame = encodedFrame(messageAt(0));
  sequence.accept(launchFrame);
  sequence.accept(encodedFrame(preparedForLaunch(launchFrame)));
  sequence.accept(encodedFrame(messageAt(1)));
  sequence.accept(encodedFrame(messageAt(6)));
  return sequence;
};

const terminalIdentity = (nativeOperationSequence: number) => ({
  generation: 1,
  nativeOperationSequence,
  terminalId: "terminal_protocol",
});

const terminalLaunch = (
  targetTriple: ProcessHostLaunchPayload["targetTriple"] = "darwin-arm64",
): ProcessHostLaunchPayload =>
  launch({
    arguments_: ["-l"],
    executable: "/bin/zsh",
    interactiveTerminal: {
      columns: 80,
      ...terminalIdentity(1),
      rows: 24,
    },
    selectedTier: "local_user_interactive_terminal",
    streamLimits: {
      maximumDataChunkBytes: 32 * 1024,
      maximumPendingInputBytes: 64 * 1024,
      maximumPendingOutputBytes: 256 * 1024,
    },
    targetTriple,
  });

const startTerminalSequence = (
  targetTriple: ProcessHostLaunchPayload["targetTriple"] = "darwin-arm64",
): ProcessHostProtocolSequence => {
  const sequence = new ProcessHostProtocolSequence(nonce);
  const launchFrame = encodedFrame({
    body: terminalLaunch(targetTriple),
    type: processHostMessageType.launch,
  });
  sequence.accept(launchFrame);
  sequence.accept(
    encodedFrame({
      body: {
        capabilityBitmap: vouchedCapabilityBitmap,
        receipt: makeProcessHostPreparedReceipt(
          nonce,
          decodeProcessHostFrame(launchFrame).payload,
        ),
        selectedTier: "local_user_interactive_terminal",
        targetTriple,
      },
      type: processHostMessageType.prepared,
    }),
  );
  sequence.accept(encodedFrame({ type: processHostMessageType.start }));
  sequence.accept(
    encodedFrame({
      body: {
        monotonicTimeNanoseconds: 1n,
        terminal: terminalIdentity(1),
      },
      type: processHostMessageType.started,
    }),
  );
  return sequence;
};

const resizeRoundTrip = (
  sequence: ProcessHostProtocolSequence,
  nativeOperationSequence: number,
): void => {
  sequence.accept(
    encodedFrame({
      body: {
        columns: 80,
        ...terminalIdentity(nativeOperationSequence),
        rows: 24,
      },
      type: processHostMessageType.terminalResize,
    }),
  );
  sequence.accept(
    encodedFrame({
      body: {
        columns: 80,
        ...terminalIdentity(nativeOperationSequence),
        operation: "resize",
        rows: 24,
      },
      type: processHostMessageType.terminalAcknowledged,
    }),
  );
};

const terminalResizeMessage = (
  columns: number,
  rows: number,
): ProcessHostMessage => ({
  body: { columns, ...terminalIdentity(2), rows },
  type: processHostMessageType.terminalResize,
});

const terminalResizeAcknowledgement = (
  columns: number,
  rows: number,
): ProcessHostMessage => ({
  body: {
    columns,
    ...terminalIdentity(2),
    operation: "resize",
    rows,
  },
  type: processHostMessageType.terminalAcknowledged,
});

const terminalWriteAcknowledgement = (
  override: Partial<{
    readonly acceptedBytes: number;
    readonly byteLength: number;
    readonly inputSequence: number;
  }> = {},
): ProcessHostMessage => ({
  body: {
    ...terminalIdentity(2),
    acceptedBytes: 1,
    byteLength: 1,
    inputId: "input_acknowledgement",
    inputSequence: 1,
    operation: "write",
    sha256: "ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb",
    ...override,
  },
  type: processHostMessageType.terminalAcknowledged,
});

const terminalSequenceAtControlLimit = (): {
  readonly nextOperationSequence: number;
  readonly sequence: ProcessHostProtocolSequence;
} => {
  const sequence = startTerminalSequence();
  const roundTrips = (PROCESS_HOST_MAX_CONTROL_MESSAGES - 4) / 2;
  Array.from({ length: roundTrips }, (_, index) => index + 2).forEach(
    (nativeOperationSequence) => {
      resizeRoundTrip(sequence, nativeOperationSequence);
    },
  );
  return { nextOperationSequence: roundTrips + 2, sequence };
};

const leaseToken = Buffer.alloc(PROCESS_HOST_LEASE_TOKEN_BYTES, 0x77);

const leaseMessage = (milliseconds: number): ProcessHostMessage => ({
  body: { milliseconds, token: leaseToken },
  type: processHostMessageType.lease,
});

const attachMessage = (): ProcessHostMessage => ({
  body: { token: leaseToken },
  type: processHostMessageType.attach,
});

const rawFrame = (
  type:
    | typeof processHostMessageType.attach
    | typeof processHostMessageType.attached
    | typeof processHostMessageType.attachedReplay
    | typeof processHostMessageType.attachReplay
    | typeof processHostMessageType.lease,
  payload: Uint8Array,
): Buffer => encodeProcessHostFrame({ nonce, payload, type });

/** An ATTACHED_REPLAY payload of `length` zero bytes whose last byte is `flags`. */
const flagsPayload = (length: number, flags: number): Buffer => {
  const bytes = Buffer.alloc(length);
  bytes.writeUInt8(flags, length - 1);
  return bytes;
};

const leasePayload = (milliseconds: number, tokenBytes = 32): Buffer => {
  const payload = Buffer.alloc(4 + tokenBytes, 0x77);
  payload.writeUInt32BE(milliseconds, 0);
  return payload;
};

/** A sequence that has accepted LAUNCH and PREPARED: the one place for a LEASE. */
const preparedSequence = (): ProcessHostProtocolSequence => {
  const sequence = new ProcessHostProtocolSequence(nonce);
  const launchFrame = encodedFrame(messageAt(0));
  sequence.accept(launchFrame);
  sequence.accept(encodedFrame(preparedForLaunch(launchFrame)));
  return sequence;
};

/** A sequence a Node that starts again builds for a running Terminal whose last operation it stored. */
const adoptedSequence = (lastOperation: number): ProcessHostProtocolSequence =>
  ProcessHostProtocolSequence.adopted({
    capabilityBitmap: vouchedCapabilityBitmap,
    nonce,
    selectedTier: "local_user_interactive_terminal",
    targetTriple: "linux-x64",
    terminal: terminalIdentity(lastOperation),
  });

describe("maia.process-host/v2 fixed binary protocol", () => {
  it("assigns the Pi RPC conversation tier the fixed native ID 5", () => {
    const expected = launch({
      selectedTier: "cooperative_pi_rpc_conversation",
    });
    const payload = encodeProcessHostLaunchPayload(expected);

    expect(payload.readUInt16BE(2)).toBe(5);
    expect(decodeProcessHostLaunchPayload(payload)).toEqual(expected);
  });

  it.each(messages())("round-trips fixed message type $type", (message) => {
    const decoded = decodeProcessHostMessage(encodedFrame(message));
    expect(decoded.nonce).toEqual(nonce);
    expect(decoded.message).toEqual(message);
  });

  it("emits the exact frame header and fixed launch-field order", () => {
    const encoded = encodedFrame({
      body: launch(),
      type: processHostMessageType.launch,
    });
    expect(encoded.subarray(0, 8)).toEqual(PROCESS_HOST_PROTOCOL_MAGIC);
    expect(encoded.readUInt16BE(8)).toBe(PROCESS_HOST_PROTOCOL_VERSION);
    expect(encoded.readUInt16BE(10)).toBe(processHostMessageType.launch);
    expect(encoded.readUInt32BE(12)).toBe(
      encoded.byteLength - PROCESS_HOST_FRAME_HEADER_BYTES,
    );
    expect(encoded.subarray(16, PROCESS_HOST_FRAME_HEADER_BYTES)).toEqual(
      nonce,
    );
    const payload = encoded.subarray(PROCESS_HOST_FRAME_HEADER_BYTES);
    expect(payload.readUInt16BE(0)).toBe(1);
    expect(payload.readUInt16BE(2)).toBe(2);
    expect(payload.readBigUInt64BE(4)).toBe(60_000n);
    expect(payload.readBigUInt64BE(12)).toBe(512n * 1024n * 1024n);
    expect(payload.readUInt32BE(20)).toBe(8);
    expect(payload.readBigUInt64BE(24)).toBe(120_000n);
    expect(payload.readUInt16BE(32)).toBe(1);
    expect(payload.readUInt16BE(34)).toBe(0);
    expect(payload.subarray(-12).readUInt32BE(0)).toBe(16 * 1024);
    expect(payload.subarray(-8).readUInt32BE(0)).toBe(64 * 1024);
    expect(payload.subarray(-4).readUInt32BE(0)).toBe(256 * 1024);
  });

  it("round-trips a Darwin inherited handle and rejects it on Windows", () => {
    const expected = launch({ invocationAttachment: "inherited-handle" });
    const payload = encodeProcessHostLaunchPayload(expected);
    expect(payload.readUInt16BE(34)).toBe(1);
    expect(decodeProcessHostLaunchPayload(payload)).toEqual(expected);
    expectProtocolReason(
      encodeLaunchFrame(
        launch({
          executable: "C:\\Windows\\System32\\cmd.exe",
          invocationAttachment: "inherited-handle",
          selectedTier: "hard_containment",
          targetTriple: "win32-x64",
          workingDirectory: "C:\\work",
        }),
      ),
      "message_invalid",
    );
  });

  it("rejects malformed, oversized, truncated, and trailing frames", () => {
    const valid = encodedFrame({ type: processHostMessageType.start });
    const malformedMagic = Buffer.from(valid);
    malformedMagic[0] = 0;
    expectProtocolReason(
      () => decodeProcessHostFrame(malformedMagic),
      "frame_invalid",
    );
    const wrongVersion = Buffer.from(valid);
    wrongVersion.writeUInt16BE(PROCESS_HOST_PROTOCOL_VERSION + 1, 8);
    expectProtocolReason(
      () => decodeProcessHostFrame(wrongVersion),
      "frame_invalid",
    );
    const unknownType = Buffer.from(valid);
    unknownType.writeUInt16BE(42, 10);
    expectProtocolReason(
      () => decodeProcessHostFrame(unknownType),
      "frame_invalid",
    );
    expectProtocolReason(
      () => decodeProcessHostFrame(valid.subarray(0, -1)),
      "frame_invalid",
    );
    expectProtocolReason(
      () => decodeProcessHostFrame(Buffer.concat([valid, Buffer.of(0)])),
      "frame_invalid",
    );
    expectProtocolReason(
      () =>
        encodeProcessHostFrame({
          nonce,
          payload: Buffer.alloc(PROCESS_HOST_MAX_PAYLOAD_BYTES + 1),
          type: processHostMessageType.stdinData,
        }),
      "message_invalid",
    );
    expectProtocolReason(
      () =>
        decodeProcessHostFrame(
          Buffer.alloc(
            PROCESS_HOST_FRAME_HEADER_BYTES +
              PROCESS_HOST_MAX_PAYLOAD_BYTES +
              1,
          ),
        ),
      "frame_limit",
    );
    expectProtocolReason(
      () =>
        encodedFrame({
          body: Buffer.alloc(0),
          type: processHostMessageType.stdinData,
        }),
      "message_invalid",
    );
  });

  it("rejects trailing payloads, invalid UTF-8, and unknown metric enums", () => {
    const trailing = encodeProcessHostFrame({
      nonce,
      payload: Buffer.of(0),
      type: processHostMessageType.start,
    });
    expectProtocolReason(
      () => decodeProcessHostMessage(trailing),
      "message_invalid",
    );
    const invalidText = encodeProcessHostFrame({
      nonce,
      payload: Buffer.from([0, 1, 0, 1, 0, 1, 255]),
      type: processHostMessageType.failed,
    });
    expectProtocolReason(
      () => decodeProcessHostMessage(invalidText),
      "text_invalid",
    );
    const invalidMetric = Buffer.alloc(80);
    invalidMetric.writeBigUInt64BE(99n, 16);
    const invalidSnapshot = encodeProcessHostFrame({
      nonce,
      payload: invalidMetric,
      type: processHostMessageType.snapshot,
    });
    expectProtocolReason(
      () => decodeProcessHostMessage(invalidSnapshot),
      "message_invalid",
    );
  });

  it("rejects a non-boolean STARTED terminal flag", () => {
    const hostile = encodedFrame({
      body: { monotonicTimeNanoseconds: 1n },
      type: processHostMessageType.started,
    });
    hostile.writeUInt16BE(2, PROCESS_HOST_FRAME_HEADER_BYTES + 8);
    expectProtocolReason(
      () => decodeProcessHostMessage(hostile),
      "message_invalid",
    );
  });

  it("encodes the v2 outcome_unknown failure code without diagnostic inference", () => {
    const encoded = encodedFrame({
      body: {
        code: "outcome_unknown",
        diagnostic: "target start acknowledgement was lost",
        phase: "launch",
      },
      type: processHostMessageType.failed,
    });
    expect(encoded.readUInt16BE(PROCESS_HOST_FRAME_HEADER_BYTES + 2)).toBe(7);
    expect(decodeProcessHostMessage(encoded).message).toEqual({
      body: {
        code: "outcome_unknown",
        diagnostic: "target start acknowledgement was lost",
        phase: "launch",
      },
      type: processHostMessageType.failed,
    });
  });

  it("admits 32 KiB Terminal writes and rejects one byte more", () => {
    const bytes = Buffer.alloc(32 * 1024, 0x20);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    expect(() =>
      encodedFrame({
        body: {
          ...terminalIdentity(2),
          byteLength: bytes.byteLength,
          bytes,
          inputId: "input_maximum",
          inputSequence: 1,
          sha256,
        },
        type: processHostMessageType.terminalWrite,
      }),
    ).not.toThrow();
    const oversized = Buffer.alloc(32 * 1024 + 1, 0x20);
    expectProtocolReason(
      () =>
        encodedFrame({
          body: {
            ...terminalIdentity(2),
            byteLength: oversized.byteLength,
            bytes: oversized,
            inputId: "input_oversized",
            inputSequence: 1,
            sha256: createHash("sha256").update(oversized).digest("hex"),
          },
          type: processHostMessageType.terminalWrite,
        }),
      "message_invalid",
    );
  });

  it("takes helper output up to the chunk limit of its tier and rejects one byte more", () => {
    const output = (bytes: number): Buffer =>
      encodeProcessHostFrame({
        nonce,
        payload: Buffer.alloc(bytes, 0x20),
        type: processHostMessageType.stdoutData,
      });
    const terminal = adoptedSequence(3);
    const lesser = startRunningSequence();

    expect(
      [17_240, 32 * 1024].map((bytes) => terminal.accept(output(bytes)).type),
    ).toEqual([
      processHostMessageType.stdoutData,
      processHostMessageType.stdoutData,
    ]);
    expect(lesser.accept(output(16 * 1024)).type).toBe(
      processHostMessageType.stdoutData,
    );
    expectProtocolReason(
      () => terminal.accept(output(32 * 1024 + 1)),
      "message_invalid",
    );
    expectProtocolReason(
      () => lesser.accept(output(16 * 1024 + 1)),
      "message_invalid",
    );
  });

  it("rejects hostile Terminal resize dimensions in both codec directions", () => {
    [
      terminalResizeMessage(1, 24),
      terminalResizeMessage(501, 24),
      terminalResizeMessage(80, 1),
      terminalResizeMessage(80, 301),
      terminalResizeAcknowledgement(1, 24),
      terminalResizeAcknowledgement(501, 24),
      terminalResizeAcknowledgement(80, 1),
      terminalResizeAcknowledgement(80, 301),
    ].forEach((message) => {
      expectProtocolReason(() => encodedFrame(message), "message_invalid");
    });

    [terminalResizeMessage(2, 2), terminalResizeMessage(500, 300)].forEach(
      (message) => {
        expect(decodeProcessHostMessage(encodedFrame(message)).message).toEqual(
          message,
        );
      },
    );

    [
      terminalResizeMessage(80, 24),
      terminalResizeAcknowledgement(80, 24),
    ].forEach((message) => {
      const hostileColumns = Buffer.from(encodedFrame(message));
      hostileColumns.writeUInt16BE(1, hostileColumns.byteLength - 4);
      expectProtocolReason(
        () => decodeProcessHostMessage(hostileColumns),
        "message_invalid",
      );
      const hostileRows = Buffer.from(encodedFrame(message));
      hostileRows.writeUInt16BE(301, hostileRows.byteLength - 2);
      expectProtocolReason(
        () => decodeProcessHostMessage(hostileRows),
        "message_invalid",
      );
    });
  });

  it("validates Terminal identity symmetrically at encode boundaries", () => {
    [
      { ...terminalIdentity(2), generation: 0 },
      { ...terminalIdentity(2), nativeOperationSequence: 0 },
      { ...terminalIdentity(2), nativeOperationSequence: 2_147_483_648 },
    ].forEach((identity) => {
      expectProtocolReason(
        () =>
          encodedFrame({
            body: identity,
            type: processHostMessageType.terminalClose,
          }),
        "message_invalid",
      );
    });
    const boundary: ProcessHostMessage = {
      body: {
        generation: 65_535,
        nativeOperationSequence: 2_147_483_647,
        terminalId: "terminal_identity_boundary",
      },
      type: processHostMessageType.terminalClose,
    };
    expect(decodeProcessHostMessage(encodedFrame(boundary)).message).toEqual(
      boundary,
    );
  });

  it("validates write acknowledgements symmetrically at encode boundaries", () => {
    [
      terminalWriteAcknowledgement({ inputSequence: 0 }),
      terminalWriteAcknowledgement({ inputSequence: 2_147_483_648 }),
      terminalWriteAcknowledgement({ acceptedBytes: 0, byteLength: 0 }),
      terminalWriteAcknowledgement({
        acceptedBytes: 32 * 1024 + 1,
        byteLength: 32 * 1024 + 1,
      }),
      terminalWriteAcknowledgement({ acceptedBytes: 0 }),
    ].forEach((message) => {
      expectProtocolReason(() => encodedFrame(message), "message_invalid");
    });
    expect(() =>
      encodedFrame(
        terminalWriteAcknowledgement({
          acceptedBytes: 32 * 1024,
          byteLength: 32 * 1024,
        }),
      ),
    ).not.toThrow();
  });

  it("counts resize, signal, close, and acknowledgement frames against the control cap", () => {
    const hostileFrames = [
      (nativeOperationSequence: number): ProcessHostMessage => ({
        body: {
          columns: 90,
          ...terminalIdentity(nativeOperationSequence),
          rows: 30,
        },
        type: processHostMessageType.terminalResize,
      }),
      (nativeOperationSequence: number): ProcessHostMessage => ({
        body: {
          ...terminalIdentity(nativeOperationSequence),
          signal: "interrupt",
        },
        type: processHostMessageType.terminalSignal,
      }),
      (nativeOperationSequence: number): ProcessHostMessage => ({
        body: terminalIdentity(nativeOperationSequence),
        type: processHostMessageType.terminalClose,
      }),
    ];
    hostileFrames.forEach((makeFrame) => {
      const { nextOperationSequence, sequence } =
        terminalSequenceAtControlLimit();
      expectProtocolReason(
        () => sequence.accept(encodedFrame(makeFrame(nextOperationSequence))),
        "frame_limit",
      );
    });

    const { nextOperationSequence, sequence } =
      terminalSequenceAtControlLimit();
    const bytes = Buffer.of(0x61);
    sequence.accept(
      encodedFrame({
        body: {
          ...terminalIdentity(nextOperationSequence),
          byteLength: 1,
          bytes,
          inputId: "input_control_limit",
          inputSequence: 1,
          sha256: createHash("sha256").update(bytes).digest("hex"),
        },
        type: processHostMessageType.terminalWrite,
      }),
    );
    expectProtocolReason(
      () =>
        sequence.accept(
          encodedFrame({
            body: {
              ...terminalIdentity(nextOperationSequence),
              acceptedBytes: 1,
              byteLength: 1,
              inputId: "input_control_limit",
              inputSequence: 1,
              operation: "write",
              sha256: createHash("sha256").update(bytes).digest("hex"),
            },
            type: processHostMessageType.terminalAcknowledged,
          }),
        ),
      "frame_limit",
    );
  });

  it.each(["linux-x64", "linux-arm64"] as const)(
    "closes a person's Terminal on %s with known-descendant cleanup",
    (targetTriple) => {
      const sequence = startTerminalSequence(targetTriple);
      sequence.accept(
        encodedFrame({
          body: terminalIdentity(2),
          type: processHostMessageType.terminalClose,
        }),
      );
      sequence.accept(
        encodedFrame({
          body: {
            ...terminalIdentity(2),
            cleanup: "cooperative_known_descendants_absent",
            operation: "close",
          },
          type: processHostMessageType.terminalAcknowledged,
        }),
      );
      sequence.accept(
        encodedFrame({
          body: { code: 0, signal: "none" },
          type: processHostMessageType.exit,
        }),
      );
      expectProtocolReason(
        () =>
          sequence.accept(
            encodedFrame({
              body: "linux_cgroup_empty",
              type: processHostMessageType.cleanup,
            }),
          ),
        "capability_invalid",
      );
      sequence.accept(
        encodedFrame({
          body: "cooperative_known_descendants_absent",
          type: processHostMessageType.cleanup,
        }),
      );
      expect(sequence.state).toBe("cleaned");
    },
  );

  it("keeps Linux trees other than a person's Terminal hard-contained", () => {
    expectProtocolReason(
      encodeLaunchFrame(
        launch({ selectedTier: "vouched_runtime", targetTriple: "linux-x64" }),
      ),
      "message_invalid",
    );
    expectProtocolReason(
      encodeLaunchFrame(terminalLaunch("win32-x64")),
      "message_invalid",
    );
  });

  it("rejects cleanup_unknown as a Terminal close acknowledgement", () => {
    const sequence = startTerminalSequence();
    sequence.accept(
      encodedFrame({
        body: terminalIdentity(2),
        type: processHostMessageType.terminalClose,
      }),
    );
    expectProtocolReason(
      () =>
        sequence.accept(
          encodedFrame({
            body: {
              ...terminalIdentity(2),
              cleanup: "cleanup_unknown",
              operation: "close",
            },
            type: processHostMessageType.terminalAcknowledged,
          }),
        ),
      "receipt_invalid",
    );
  });

  it("rejects hostile launch paths, text, counts, and Windows key collisions", () => {
    expectProtocolReason(
      encodeLaunchFrame(launch({ executable: "relative/git" })),
      "message_invalid",
    );
    expectProtocolReason(
      encodeLaunchFrame(launch({ arguments_: ["bad\0argument"] })),
      "text_invalid",
    );
    expectProtocolReason(
      encodeLaunchFrame(
        launch({ arguments_: Array.from({ length: 129 }, () => "argument") }),
      ),
      "message_invalid",
    );
    expectProtocolReason(
      encodeLaunchFrame(launch({ selectedTier: "hard_containment" })),
      "message_invalid",
    );
    expectProtocolReason(
      encodeLaunchFrame(
        launch({
          environment: { ["Path"]: "one", ["PATH"]: "two" },
          executable: "C:\\Windows\\System32\\cmd.exe",
          targetTriple: "win32-x64",
          workingDirectory: "C:\\work",
        }),
      ),
      "message_invalid",
    );
    [
      ["\\Windows\\System32\\cmd.exe", "\\work"],
      ["\\\\?\\C:\\Windows\\System32\\cmd.exe", "C:\\work"],
      ["\\\\.\\C:\\Windows\\System32\\cmd.exe", "C:\\work"],
      ["\\\\server", "\\\\server"],
    ].forEach(([executable, workingDirectory]) => {
      expectProtocolReason(
        encodeLaunchFrame(
          launch({
            executable,
            targetTriple: "win32-x64",
            workingDirectory,
          }),
        ),
        "message_invalid",
      );
    });
  });

  it("uses the XState sequence to reject wrong nonce and lifecycle order", () => {
    const sequence = new ProcessHostProtocolSequence(nonce);
    expectProtocolReason(
      () =>
        sequence.accept(encodedFrame({ type: processHostMessageType.start })),
      "order_invalid",
    );
    const wrongNonce = Buffer.alloc(PROCESS_HOST_NONCE_BYTES, 0x33);
    expectProtocolReason(
      () =>
        sequence.accept(
          encodeProcessHostMessage(wrongNonce, {
            body: launch(),
            type: processHostMessageType.launch,
          }),
        ),
      "nonce_invalid",
    );
  });

  it("encodes LEASE as milliseconds plus the token, ATTACH as the bare token and ATTACHED as two offsets", () => {
    const lease = encodedFrame(leaseMessage(600_000));
    expect(lease.readUInt16BE(10)).toBe(processHostMessageType.lease);
    expect(lease.readUInt32BE(12)).toBe(4 + PROCESS_HOST_LEASE_TOKEN_BYTES);
    expect(lease.readUInt32BE(PROCESS_HOST_FRAME_HEADER_BYTES)).toBe(600_000);
    expect(lease.subarray(PROCESS_HOST_FRAME_HEADER_BYTES + 4)).toEqual(
      leaseToken,
    );
    expect(decodeProcessHostMessage(lease).message).toEqual(
      leaseMessage(600_000),
    );

    const attach = encodedFrame(attachMessage());
    expect(attach.readUInt16BE(10)).toBe(processHostMessageType.attach);
    expect(attach.subarray(PROCESS_HOST_FRAME_HEADER_BYTES)).toEqual(
      leaseToken,
    );
    expect(decodeProcessHostMessage(attach).message).toEqual(attachMessage());

    const attached = encodedFrame({
      body: { stderrBytes: 5n, stdoutBytes: 7n },
      type: processHostMessageType.attached,
    });
    expect(attached.readUInt16BE(10)).toBe(processHostMessageType.attached);
    expect(attached.readUInt32BE(12)).toBe(16);
    expect(attached.readBigUInt64BE(PROCESS_HOST_FRAME_HEADER_BYTES)).toBe(7n);
    expect(attached.readBigUInt64BE(PROCESS_HOST_FRAME_HEADER_BYTES + 8)).toBe(
      5n,
    );
    expect(decodeProcessHostMessage(attached).message).toEqual({
      body: { stderrBytes: 5n, stdoutBytes: 7n },
      type: processHostMessageType.attached,
    });
  });

  it("encodes ATTACH_REPLAY as the bare token and ATTACHED_REPLAY as two offsets, a frame index and one flags byte", () => {
    const attachReplay = encodedFrame({
      body: { token: leaseToken },
      type: processHostMessageType.attachReplay,
    });
    expect(attachReplay.readUInt16BE(10)).toBe(12);
    expect(attachReplay.subarray(PROCESS_HOST_FRAME_HEADER_BYTES)).toEqual(
      leaseToken,
    );
    expect(decodeProcessHostMessage(attachReplay).message).toEqual({
      body: { token: leaseToken },
      type: processHostMessageType.attachReplay,
    });

    [true, false].forEach((stable) => {
      const body = {
        firstFrameIndex: 11n,
        stable,
        stderrBytes: 5n,
        stdoutBytes: 7n,
      };
      const answer = encodedFrame({
        body,
        type: processHostMessageType.attachedReplay,
      });
      const field = (at: number): bigint =>
        answer.readBigUInt64BE(PROCESS_HOST_FRAME_HEADER_BYTES + at);
      expect(answer.readUInt16BE(10)).toBe(32_779);
      expect(answer.readUInt32BE(12)).toBe(25);
      expect([field(0), field(8), field(16)]).toEqual([7n, 5n, 11n]);
      expect(answer.readUInt8(PROCESS_HOST_FRAME_HEADER_BYTES + 24)).toBe(
        stable ? 1 : 0,
      );
      expect(decodeProcessHostMessage(answer).message).toEqual({
        body,
        type: processHostMessageType.attachedReplay,
      });
    });
  });

  it("fails closed on an ATTACHED_REPLAY of the wrong length or with a flag it does not know", () => {
    [24, 26].forEach((length) => {
      expect(() =>
        decodeProcessHostMessage(
          rawFrame(
            processHostMessageType.attachedReplay,
            flagsPayload(length, 1),
          ),
        ),
      ).toThrow(expect.objectContaining({ name: "ProcessHostProtocolError" }));
    });
    [2, 3, 128, 255].forEach((flags) => {
      expectProtocolReason(
        () =>
          decodeProcessHostMessage(
            rawFrame(
              processHostMessageType.attachedReplay,
              flagsPayload(25, flags),
            ),
          ),
        "message_invalid",
      );
    });
    [31, 33].forEach((length) => {
      expect(() =>
        decodeProcessHostMessage(
          rawFrame(
            processHostMessageType.attachReplay,
            Buffer.alloc(length, 1),
          ),
        ),
      ).toThrow(expect.objectContaining({ name: "ProcessHostProtocolError" }));
    });
  });

  it("holds a lease to one second through one hour in both codec directions", () => {
    [1000, 600_000, 3_600_000].forEach((milliseconds) => {
      const frame = encodedFrame(leaseMessage(milliseconds));
      expect(decodeProcessHostMessage(frame).message).toEqual(
        leaseMessage(milliseconds),
      );
    });
    [
      0,
      999,
      3_600_001,
      1000.5,
      -1,
      Number.NaN,
      Number.POSITIVE_INFINITY,
    ].forEach((milliseconds) => {
      expectProtocolReason(
        () => encodedFrame(leaseMessage(milliseconds)),
        "message_invalid",
      );
    });
    [0, 999, 3_600_001, 4_294_967_295].forEach((milliseconds) => {
      expectProtocolReason(
        () =>
          decodeProcessHostMessage(
            rawFrame(processHostMessageType.lease, leasePayload(milliseconds)),
          ),
        "message_invalid",
      );
    });
  });

  it("takes only a token of exactly 32 bytes", () => {
    [0, 31, 33].forEach((length) => {
      expect(() =>
        encodedFrame({
          body: { milliseconds: 1000, token: Buffer.alloc(length, 1) },
          type: processHostMessageType.lease,
        }),
      ).toThrow(expect.objectContaining({ name: "ProcessHostProtocolError" }));
      expect(() =>
        encodedFrame({
          body: { token: Buffer.alloc(length, 1) },
          type: processHostMessageType.attach,
        }),
      ).toThrow(expect.objectContaining({ name: "ProcessHostProtocolError" }));
    });
    [31, 33].forEach((length) => {
      expect(() =>
        decodeProcessHostMessage(
          rawFrame(processHostMessageType.lease, leasePayload(1000, length)),
        ),
      ).toThrow(expect.objectContaining({ name: "ProcessHostProtocolError" }));
      expect(() =>
        decodeProcessHostMessage(
          rawFrame(processHostMessageType.attach, Buffer.alloc(length, 1)),
        ),
      ).toThrow(expect.objectContaining({ name: "ProcessHostProtocolError" }));
    });
    [15, 17].forEach((length) => {
      expect(() =>
        decodeProcessHostMessage(
          rawFrame(processHostMessageType.attached, Buffer.alloc(length)),
        ),
      ).toThrow(expect.objectContaining({ name: "ProcessHostProtocolError" }));
    });
  });

  it("admits one LEASE, only between PREPARED and START", () => {
    expectProtocolReason(() => {
      const early = new ProcessHostProtocolSequence(nonce);
      early.accept(encodedFrame(messageAt(0)));
      early.accept(encodedFrame(leaseMessage(1000)));
    }, "order_invalid");

    const sequence = preparedSequence();
    sequence.accept(encodedFrame(leaseMessage(1000)));
    expect(sequence.state).toBe("leased");
    expectProtocolReason(
      () => sequence.accept(encodedFrame(leaseMessage(1000))),
      "order_invalid",
    );
    sequence.accept(encodedFrame({ type: processHostMessageType.start }));
    expect(sequence.state).not.toBe("leased");

    const started = preparedSequence();
    started.accept(encodedFrame({ type: processHostMessageType.start }));
    expectProtocolReason(
      () => started.accept(encodedFrame(leaseMessage(1000))),
      "order_invalid",
    );
  });

  it("keeps ATTACH and ATTACHED off the launch connection", () => {
    const sequence = preparedSequence();
    expectProtocolReason(
      () => sequence.accept(encodedFrame(attachMessage())),
      "message_invalid",
    );
    expectProtocolReason(
      () =>
        sequence.accept(
          encodedFrame({
            body: { stderrBytes: 0n, stdoutBytes: 0n },
            type: processHostMessageType.attached,
          }),
        ),
      "message_invalid",
    );
  });

  it("keeps ATTACH_REPLAY and ATTACHED_REPLAY off the launch connection", () => {
    const sequence = preparedSequence();
    expectProtocolReason(
      () =>
        sequence.accept(
          encodedFrame({
            body: { token: leaseToken },
            type: processHostMessageType.attachReplay,
          }),
        ),
      "message_invalid",
    );
    expectProtocolReason(
      () =>
        sequence.accept(
          encodedFrame({
            body: {
              firstFrameIndex: 0n,
              stable: true,
              stderrBytes: 0n,
              stdoutBytes: 0n,
            },
            type: processHostMessageType.attachedReplay,
          }),
        ),
      "message_invalid",
    );
  });

  it("adopts a running Terminal with the bindings of its earlier launch", () => {
    // It starts running, takes the helper's output and follows the stored operation.
    const sequence = adoptedSequence(3);
    expect(sequence.state).toBe("running");
    sequence.accept(encodedFrame(messageAt(7)));
    resizeRoundTrip(sequence, 4);

    // The next operation follows the stored one; a launch's first is stale.
    expectProtocolReason(() => {
      resizeRoundTrip(adoptedSequence(3), 3);
    }, "receipt_invalid");
    // A launch cannot repeat, and a foreign nonce fails.
    expectProtocolReason(
      () => adoptedSequence(3).accept(encodedFrame(messageAt(0))),
      "order_invalid",
    );
    expectProtocolReason(
      () =>
        adoptedSequence(3).accept(
          encodeProcessHostMessage(
            Buffer.alloc(PROCESS_HOST_NONCE_BYTES, 1),
            messageAt(7),
          ),
        ),
      "nonce_invalid",
    );

    // The tier and the target stay bound: a Linux Terminal's proof alone ends it.
    const ending = adoptedSequence(3);
    ending.accept(encodedFrame(messageAt(11)));
    expectProtocolReason(
      () => ending.accept(encodedFrame(messageAt(13))),
      "capability_invalid",
    );
    ending.accept(encodedFrame(messageAt(14)));
    expect(ending.state).toBe("cleaned");
  });

  it("binds PREPARED to the exact launch bytes and nonce", () => {
    const sequence = new ProcessHostProtocolSequence(nonce);
    const launchFrame = encodedFrame(messageAt(0));
    sequence.accept(launchFrame);
    expectProtocolReason(
      () => sequence.accept(encodedFrame(messageAt(5))),
      "receipt_invalid",
    );
    const { payload } = decodeProcessHostFrame(launchFrame);
    const prepared = preparedForLaunch(launchFrame);
    sequence.accept(
      encodedFrame({
        ...prepared,
        body: {
          ...prepared.body,
          receipt: makeProcessHostPreparedReceipt(nonce, payload),
        },
      }),
    );
    expect(sequence.state).toBe("prepared");
  });

  it("rejects unknown or tier-incomplete capability declarations", () => {
    const launchFrame = encodedFrame(messageAt(0));
    const prepared = preparedForLaunch(launchFrame);
    expectProtocolReason(
      () =>
        encodedFrame({
          ...prepared,
          body: {
            ...prepared.body,
            capabilityBitmap:
              PROCESS_HOST_KNOWN_CAPABILITY_BITMAP | (1n << 63n),
          },
        }),
      "message_invalid",
    );
    expectProtocolReason(
      () =>
        encodedFrame({
          ...prepared,
          body: {
            ...prepared.body,
            capabilityBitmap: 15n,
            selectedTier: "hard_containment",
            targetTriple: "linux-x64",
          },
        }),
      "message_invalid",
    );
    expectProtocolReason(
      () =>
        encodedFrame({
          ...prepared,
          body: {
            ...prepared.body,
            capabilityBitmap: processHostCapabilityBit.survivorCleanup,
          },
        }),
      "message_invalid",
    );
  });

  it("rejects capability drift and platform-inconsistent cleanup proofs", () => {
    const running = startRunningSequence();
    expectProtocolReason(
      () =>
        running.accept(
          encodedFrame({
            body: {
              capabilityBitmap: 15n,
              host: unavailableSnapshotMetrics(),
              target: unavailableSnapshotMetrics(),
            },
            type: processHostMessageType.snapshot,
          }),
        ),
      "capability_invalid",
    );

    const failed = new ProcessHostProtocolSequence(nonce);
    failed.accept(encodedFrame(messageAt(0)));
    failed.accept(
      encodedFrame({
        body: { code: "internal", diagnostic: "host failed", phase: "prepare" },
        type: processHostMessageType.failed,
      }),
    );
    expectProtocolReason(
      () =>
        failed.accept(
          encodedFrame({
            body: "windows_job_empty",
            type: processHostMessageType.cleanup,
          }),
        ),
      "capability_invalid",
    );
    failed.accept(
      encodedFrame({
        body: "cleanup_unknown",
        type: processHostMessageType.cleanup,
      }),
    );
    expect(failed.state).toBe("cleaned");
  });

  it.each([
    "cooperative_multi_pgid",
    "cooperative_pi_rpc_conversation",
  ] as const)("binds known-descendant cleanup proof to %s", (selectedTier) => {
    const sequence = new ProcessHostProtocolSequence(nonce);
    const launchFrame = encodedFrame({
      body: launch({ selectedTier }),
      type: processHostMessageType.launch,
    });
    sequence.accept(launchFrame);
    sequence.accept(
      encodedFrame({
        body: {
          capabilityBitmap: vouchedCapabilityBitmap,
          receipt: makeProcessHostPreparedReceipt(
            nonce,
            decodeProcessHostFrame(launchFrame).payload,
          ),
          selectedTier,
          targetTriple: "darwin-arm64",
        },
        type: processHostMessageType.prepared,
      }),
    );
    sequence.accept(encodedFrame({ type: processHostMessageType.start }));
    sequence.accept(
      encodedFrame({
        body: { monotonicTimeNanoseconds: 1n },
        type: processHostMessageType.started,
      }),
    );
    sequence.accept(
      encodedFrame({
        body: { code: 0, signal: "none" },
        type: processHostMessageType.exit,
      }),
    );
    expectProtocolReason(
      () =>
        sequence.accept(
          encodedFrame({
            body: "cooperative_group_complete",
            type: processHostMessageType.cleanup,
          }),
        ),
      "capability_invalid",
    );
    sequence.accept(
      encodedFrame({
        body: "cooperative_known_descendants_absent",
        type: processHostMessageType.cleanup,
      }),
    );
    expect(sequence.state).toBe("cleaned");
  });

  it("rejects a vouched host without cooperative wall-time enforcement", () => {
    const launchFrame = encodedFrame(messageAt(0));
    const prepared = preparedForLaunch(launchFrame);
    expectProtocolReason(
      () =>
        encodedFrame({
          ...prepared,
          body: {
            ...prepared.body,
            capabilityBitmap: 0n,
          },
        }),
      "message_invalid",
    );
  });

  it("accepts bounded streaming snapshots without treating them as control", () => {
    const sequence = startRunningSequence();
    const snapshot = encodedFrame(messageAt(9));
    expect(sequence.acceptOwnedSnapshot(snapshot).capabilityBitmap).toBe(
      vouchedCapabilityBitmap,
    );
    Array.from({ length: 5000 }).forEach(() => sequence.accept(snapshot));
    expect(sequence.state).toBe("running");
  });
});
