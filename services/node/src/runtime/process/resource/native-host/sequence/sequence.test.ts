import { describe, expect, it } from "vitest";

import {
  PROCESS_HOST_MAX_CONTROL_MESSAGES,
  type ProcessHostMessage,
  processHostMessageType,
  type ProcessHostTerminalIdentity,
} from "../protocol/index.js";
import {
  cleanupMessage,
  closeOperation,
  driftedSnapshotMessage,
  exitMessage,
  frameOf,
  launchMessage,
  launchPayload,
  nonce,
  otherNonce,
  outputMessage,
  preparedMessage,
  resizeAcknowledgement,
  resizeOperation,
  signalAcknowledgement,
  signalOperation,
  snapshotMessage,
  startedMessage,
  startMessage,
  terminalIdentity,
  terminalPayload,
  writeAcknowledgement,
  writeDigest,
  writeOperation,
} from "../testing/process-host-messages.js";
import {
  accepting,
  adoptedSequence,
  expectProtocolReason,
  refuses,
  runningSequence,
  sequenceAfter,
  terminalSequence,
} from "../testing/process-host-sequences.js";

import { ProcessHostProtocolSequence } from "./sequence.js";

describe("process-host protocol sequence order", () => {
  it("walks a launch to its cleanup through the states the lifecycle names", () => {
    const sequence = new ProcessHostProtocolSequence(nonce);
    const launched = launchPayload();
    const states = [
      launchMessage(launched),
      preparedMessage(launched),
      startMessage,
      startedMessage(),
      {
        body: Buffer.from("input"),
        type: processHostMessageType.stdinData,
      } satisfies ProcessHostMessage,
      { type: processHostMessageType.stdinClose } satisfies ProcessHostMessage,
      outputMessage(8),
      snapshotMessage,
      exitMessage,
      cleanupMessage("cooperative_group_complete"),
    ].map((message) => {
      sequence.accept(frameOf(message));
      return sequence.state;
    });

    expect(states).toEqual([
      "launch-sent",
      "prepared",
      "start-sent",
      "running",
      "running",
      "running",
      "running",
      "running",
      "terminal",
      "cleaned",
    ]);
    refuses(sequence, startMessage, "order_invalid");
  });

  it("answers can() with the messages the state takes, and refuses the ATTACH family", () => {
    const sequence = new ProcessHostProtocolSequence(nonce);
    expect(sequence.can(processHostMessageType.launch)).toBe(true);
    expect(sequence.can(processHostMessageType.start)).toBe(false);
    accepting(sequence, launchMessage(launchPayload()));
    expect(sequence.can(processHostMessageType.prepared)).toBe(true);
    expect(sequence.can(processHostMessageType.launch)).toBe(false);
    [
      processHostMessageType.attach,
      processHostMessageType.attached,
      processHostMessageType.attachReplay,
      processHostMessageType.attachedReplay,
    ].forEach((type) => {
      expectProtocolReason(() => sequence.can(type), "message_invalid");
    });
  });

  it("checks the nonce before the order, and a refusal leaves the state as it was", () => {
    const sequence = new ProcessHostProtocolSequence(nonce);
    expectProtocolReason(
      () => sequence.accept(frameOf(startMessage, otherNonce)),
      "nonce_invalid",
    );
    refuses(sequence, startMessage, "order_invalid");
    expect(sequence.state).toBe("initial");
    accepting(sequence, launchMessage(launchPayload()));
    expect(sequence.state).toBe("launch-sent");
  });

  it("refuses a nonce of the wrong size", () => {
    expectProtocolReason(
      () => new ProcessHostProtocolSequence(Buffer.alloc(8)),
      "message_invalid",
    );
  });

  it("ends a failed launch in cleanup, and refuses an exit after the failure", () => {
    const sequence = sequenceAfter(launchMessage(launchPayload()), {
      body: { code: "internal", diagnostic: "host failed", phase: "prepare" },
      type: processHostMessageType.failed,
    });
    expect(sequence.state).toBe("failed");
    refuses(sequence, exitMessage, "order_invalid");
    accepting(sequence, cleanupMessage("cleanup_unknown"));
    expect(sequence.state).toBe("cleaned");
  });

  it("refuses a cleanup proof before any launch fixed the target", () => {
    expectProtocolReason(
      () => sequenceAfter(cleanupMessage("cleanup_unknown")),
      "capability_invalid",
    );
  });

  it("takes a terminate request from a running helper into terminating", () => {
    const sequence = runningSequence();
    accepting(sequence, {
      body: "wall_time_limit",
      type: processHostMessageType.terminate,
    });
    expect(sequence.state).toBe("terminating");
    refuses(sequence, startedMessage(), "order_invalid");
  });

  it("refuses the control message beyond the limit, and counts no stream frame", () => {
    const sequence = terminalSequence();
    // LAUNCH, PREPARED, START and STARTED are the first four control messages.
    const roundTrips = (PROCESS_HOST_MAX_CONTROL_MESSAGES - 4) / 2;
    Array.from({ length: roundTrips }, (_, index) =>
      terminalIdentity(index + 2),
    ).forEach((identity) => {
      accepting(
        sequence,
        resizeOperation.request(identity),
        resizeOperation.acknowledge(identity),
      );
    });
    accepting(sequence, outputMessage(1));
    refuses(
      sequence,
      resizeOperation.request(terminalIdentity(roundTrips + 2)),
      "frame_limit",
    );
  });
});

/** terminal.test.ts covers the binding itself; these prove the sequence consults it. */
describe("process-host protocol sequence Terminal binding", () => {
  it.each([
    ["no Terminal", undefined],
    ["another generation", terminalIdentity(1, { generation: 2 })],
    ["another operation", terminalIdentity(2)],
  ] as const)(
    "refuses STARTED with %s for a launched Terminal",
    (_name, terminal) => {
      const launched = terminalPayload();
      const sequence = sequenceAfter(
        launchMessage(launched),
        preparedMessage(launched),
        startMessage,
      );
      refuses(sequence, startedMessage(terminal), "receipt_invalid");
      accepting(sequence, startedMessage(terminalIdentity(1)));
      expect(sequence.state).toBe("running");
    },
  );

  it("refuses a Terminal on STARTED when the launch bound none", () => {
    const launched = launchPayload();
    const sequence = sequenceAfter(
      launchMessage(launched),
      preparedMessage(launched),
      startMessage,
    );
    refuses(sequence, startedMessage(terminalIdentity(1)), "receipt_invalid");
  });

  it("refuses a Terminal request outside the Terminal tier", () => {
    refuses(
      runningSequence(),
      resizeOperation.request(terminalIdentity(2)),
      "receipt_invalid",
    );
  });

  it("refuses a skipped operation and still takes the next one", () => {
    const sequence = terminalSequence();
    refuses(
      sequence,
      resizeOperation.request(terminalIdentity(3)),
      "receipt_invalid",
    );
    accepting(sequence, resizeOperation.request(terminalIdentity(2)));
    expect(sequence.state).toBe("running");
  });

  it("takes one request at a time, and the next after its acknowledgement", () => {
    const sequence = terminalSequence();
    accepting(sequence, resizeOperation.request(terminalIdentity(2)));
    refuses(
      sequence,
      signalOperation.request(terminalIdentity(3)),
      "receipt_invalid",
    );
    accepting(
      sequence,
      resizeOperation.acknowledge(terminalIdentity(2)),
      signalOperation.request(terminalIdentity(3)),
    );
  });

  it("takes each kind of request and its matching acknowledgement", () => {
    [resizeOperation, signalOperation, writeOperation].forEach((operation) => {
      const sequence = terminalSequence();
      accepting(
        sequence,
        operation.request(terminalIdentity(2)),
        operation.acknowledge(terminalIdentity(2)),
        resizeOperation.request(terminalIdentity(3)),
      );
    });
    const closing = terminalSequence();
    accepting(
      closing,
      closeOperation.request(terminalIdentity(2)),
      closeOperation.acknowledge(terminalIdentity(2)),
    );
    expect(closing.state).toBe("terminating");
  });

  it("refuses an acknowledgement with no request pending, and a second answer to one", () => {
    const sequence = terminalSequence();
    const acknowledgement = resizeOperation.acknowledge(terminalIdentity(2));
    refuses(sequence, acknowledgement, "receipt_invalid");
    accepting(
      sequence,
      resizeOperation.request(terminalIdentity(2)),
      acknowledgement,
    );
    refuses(sequence, acknowledgement, "receipt_invalid");
  });

  it.each([
    ["a resize answered by a signal", resizeOperation, signalAcknowledgement],
    [
      "a resize answered with other rows",
      resizeOperation,
      (identity: ProcessHostTerminalIdentity) =>
        resizeAcknowledgement(identity, 80, 25),
    ],
    [
      "a write answered with another digest",
      writeOperation,
      (identity: ProcessHostTerminalIdentity) =>
        writeAcknowledgement(identity, { sha256: writeDigest("b") }),
    ],
  ] as const)(
    "refuses %s and keeps the request pending",
    (_name, operation, wrongAnswer) => {
      const sequence = terminalSequence();
      const identity = terminalIdentity(2);
      accepting(sequence, operation.request(identity));
      refuses(sequence, wrongAnswer(identity), "receipt_invalid");
      accepting(sequence, operation.acknowledge(identity));
    },
  );
});

describe("process-host protocol sequence adoption", () => {
  it("starts running with the capability, target and tier of the earlier launch", () => {
    const sequence = adoptedSequence(3);
    expect(sequence.state).toBe("running");
    expect(sequence.can(processHostMessageType.launch)).toBe(false);
    expect(sequence.can(processHostMessageType.stdinData)).toBe(true);
    refuses(sequence, driftedSnapshotMessage, "capability_invalid");
    accepting(sequence, snapshotMessage);
    expect(sequence.state).toBe("running");
  });

  it("refuses a second STARTED and takes the Terminal operation after the stored one", () => {
    const sequence = adoptedSequence(3);
    refuses(sequence, startedMessage(terminalIdentity(3)), "order_invalid");
    accepting(
      sequence,
      resizeOperation.request(terminalIdentity(4)),
      resizeOperation.acknowledge(terminalIdentity(4)),
    );
  });
});
