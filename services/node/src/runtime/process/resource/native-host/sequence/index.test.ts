import { describe, expect, it } from "vitest";

import {
  decodeProcessHostFrame,
  encodeProcessHostFrame,
  makeProcessHostPreparedReceipt,
  PROCESS_HOST_FRAME_HEADER_BYTES,
  PROCESS_HOST_KNOWN_CAPABILITY_BITMAP,
  processHostMessageType,
} from "../protocol/index.js";
import {
  capabilityBitmap,
  cleanupMessage,
  driftedSnapshotMessage,
  exitMessage,
  frameOf,
  launchMessage,
  launchPayload,
  nonce,
  otherNonce,
  outputMessage,
  preparedMessage,
  snapshotMessage,
  startedMessage,
  startMessage,
  terminalPayload,
} from "../testing/process-host-messages.js";
import {
  accepting,
  expectProtocolReason,
  refuses,
  runningSequence,
  sequenceAfter,
  terminalSequence,
} from "../testing/process-host-sequences.js";

import { ProcessHostProtocolSequence } from "./index.js";

const refusesSnapshotPayload = (
  sequence: ProcessHostProtocolSequence,
  frame: Buffer,
  reason: string,
): void => {
  expectProtocolReason(
    () => sequence.acceptOwnedSnapshotPayload(frame),
    reason,
  );
};

/** A raw output frame: the message encoder refuses a chunk beyond the lesser limit. */
const outputFrame = (
  bytes: number,
  type:
    | typeof processHostMessageType.stderrData
    | typeof processHostMessageType.stdoutData,
): Buffer =>
  encodeProcessHostFrame({ nonce, payload: Buffer.alloc(bytes, 0x20), type });

describe("process-host protocol sequence owned frames", () => {
  it("takes an owned frame as it takes a copied one", () => {
    const launched = frameOf(launchMessage(launchPayload()));
    const owned = new ProcessHostProtocolSequence(nonce).acceptOwned(launched);
    const copied = new ProcessHostProtocolSequence(nonce).accept(launched);
    expect(owned).toEqual(copied);
  });

  it("refuses an owned frame with a foreign nonce or a truncated header", () => {
    const sequence = new ProcessHostProtocolSequence(nonce);
    expectProtocolReason(
      () =>
        sequence.acceptOwned(
          frameOf(launchMessage(launchPayload()), otherNonce),
        ),
      "nonce_invalid",
    );
    expectProtocolReason(
      () =>
        sequence.acceptOwned(Buffer.alloc(PROCESS_HOST_FRAME_HEADER_BYTES - 1)),
      "frame_invalid",
    );
    expect(sequence.state).toBe("initial");
  });

  it("hands back the payload of a snapshot that matches the bound capability", () => {
    const sequence = runningSequence();
    const frame = frameOf(snapshotMessage);
    expect(sequence.acceptOwnedSnapshotPayload(frame)).toEqual(
      frame.subarray(PROCESS_HOST_FRAME_HEADER_BYTES),
    );
    expect(sequence.acceptOwnedSnapshot(frame)).toMatchObject({
      capabilityBitmap,
      host: { cpuTimeMilliseconds: { state: "available", value: 12n } },
    });
    expect(sequence.state).toBe("running");
  });

  it("refuses an owned snapshot of the wrong type, nonce or capability", () => {
    const sequence = runningSequence();
    refusesSnapshotPayload(
      sequence,
      frameOf(outputMessage(4)),
      "frame_invalid",
    );
    refusesSnapshotPayload(
      sequence,
      frameOf(snapshotMessage, otherNonce),
      "nonce_invalid",
    );
    refusesSnapshotPayload(
      sequence,
      frameOf(driftedSnapshotMessage),
      "capability_invalid",
    );
    refusesSnapshotPayload(
      sequence,
      frameOf(driftedSnapshotMessage, otherNonce),
      "nonce_invalid",
    );
  });

  it("checks the payload before the nonce, and the capability before the order", () => {
    const sequence = new ProcessHostProtocolSequence(nonce);
    const truncated = encodeProcessHostFrame({
      nonce: otherNonce,
      payload: Buffer.alloc(10),
      type: processHostMessageType.snapshot,
    });
    refusesSnapshotPayload(sequence, truncated, "message_invalid");
    // PREPARED has not set a capability yet.
    refusesSnapshotPayload(
      sequence,
      frameOf(snapshotMessage),
      "capability_invalid",
    );
    const launched = launchPayload();
    accepting(sequence, launchMessage(launched), preparedMessage(launched));
    // The capability matches, but the lifecycle takes no snapshot before START.
    refusesSnapshotPayload(sequence, frameOf(snapshotMessage), "order_invalid");
    expect(sequence.state).toBe("prepared");
  });

  it("refuses a snapshot after the helper exited", () => {
    const sequence = accepting(runningSequence(), exitMessage);
    expectProtocolReason(
      () => sequence.acceptOwnedSnapshot(frameOf(snapshotMessage)),
      "order_invalid",
    );
  });
});

describe("process-host protocol sequence bindings", () => {
  it("refuses a PREPARED before any launch", () => {
    expectProtocolReason(
      () => sequenceAfter(preparedMessage(launchPayload())),
      "receipt_invalid",
    );
  });

  it("refuses a PREPARED that does not answer this launch", () => {
    const launched = launchPayload();
    const foreignReceipt = makeProcessHostPreparedReceipt(
      otherNonce,
      decodeProcessHostFrame(frameOf(launchMessage(launched))).payload,
    );
    [
      { receipt: foreignReceipt },
      { selectedTier: "cooperative_multi_pgid" as const },
    ].forEach((override) => {
      const sequence = sequenceAfter(launchMessage(launched));
      refuses(sequence, preparedMessage(launched, override), "receipt_invalid");
      expect(sequence.state).toBe("launch-sent");
    });
  });

  it("refuses a PREPARED for another target than the launch named", () => {
    const launched = terminalPayload();
    const sequence = sequenceAfter(launchMessage(launched));
    refuses(
      sequence,
      preparedMessage(launched, { targetTriple: "linux-x64" }),
      "receipt_invalid",
    );
    accepting(sequence, preparedMessage(launched));
    expect(sequence.state).toBe("prepared");
  });

  it("refuses a snapshot that drifts from the capability PREPARED bound", () => {
    const sequence = runningSequence();
    refuses(sequence, driftedSnapshotMessage, "capability_invalid");
    accepting(sequence, snapshotMessage);
    expect(sequence.state).toBe("running");
  });

  it.each([
    processHostMessageType.stderrData,
    processHostMessageType.stdoutData,
  ] as const)(
    "refuses output on stream %s beyond the chunk limit of the launch tier",
    (stream) => {
      const sequence = runningSequence();
      sequence.accept(outputFrame(16 * 1024, stream));
      expectProtocolReason(
        () => sequence.accept(outputFrame(16 * 1024 + 1, stream)),
        "message_invalid",
      );
      const terminal = terminalSequence();
      terminal.accept(outputFrame(32 * 1024, stream));
      expectProtocolReason(
        () => terminal.accept(outputFrame(32 * 1024 + 1, stream)),
        "message_invalid",
      );
    },
  );

  it("refuses a cleanup proof the target and tier do not allow", () => {
    const sequence = accepting(runningSequence(), exitMessage);
    (
      [
        "windows_job_empty",
        "linux_cgroup_empty",
        "cooperative_known_descendants_absent",
      ] as const
    ).forEach((proof) => {
      refuses(sequence, cleanupMessage(proof), "capability_invalid");
    });
    expect(sequence.state).toBe("terminal");
    accepting(sequence, cleanupMessage("cooperative_group_complete"));
    expect(sequence.state).toBe("cleaned");
  });

  it.each([
    {
      foreignProof: "windows_job_empty",
      launched: launchPayload({
        selectedTier: "hard_containment",
        targetTriple: "linux-x64",
      }),
      name: "linux-x64",
      proof: "linux_cgroup_empty",
    },
    {
      foreignProof: "linux_cgroup_empty",
      launched: launchPayload({
        executable: "C:\\Windows\\System32\\cmd.exe",
        selectedTier: "hard_containment",
        targetTriple: "win32-x64",
        workingDirectory: "C:\\work",
      }),
      name: "win32-x64",
      proof: "windows_job_empty",
    },
  ] as const)(
    "takes only the cleanup proof of a hard-contained $name tree",
    ({ foreignProof, launched, proof }) => {
      const sequence = sequenceAfter(
        launchMessage(launched),
        preparedMessage(launched, {
          capabilityBitmap: PROCESS_HOST_KNOWN_CAPABILITY_BITMAP,
        }),
        startMessage,
        startedMessage(),
        exitMessage,
      );
      ([foreignProof, "cooperative_group_complete"] as const).forEach(
        (wrong) => {
          refuses(sequence, cleanupMessage(wrong), "capability_invalid");
        },
      );
      accepting(sequence, cleanupMessage(proof));
      expect(sequence.state).toBe("cleaned");
    },
  );
});
