import { expect } from "vitest";

import type { ProcessHostMessage } from "../protocol/index.js";
import { ProcessHostProtocolSequence } from "../sequence/index.js";

import {
  capabilityBitmap,
  frameOf,
  launchMessage,
  launchPayload,
  nonce,
  preparedMessage,
  startedMessage,
  startMessage,
  terminalIdentity,
  terminalPayload,
} from "./process-host-messages.js";

export const expectProtocolReason = (
  run: () => unknown,
  reason: string,
): void => {
  expect(run).toThrow(
    expect.objectContaining({ name: "ProcessHostProtocolError", reason }),
  );
};

/** Expects the sequence to refuse the message with the reason. */
export const refuses = (
  sequence: ProcessHostProtocolSequence,
  message: ProcessHostMessage,
  reason: string,
): void => {
  expectProtocolReason(() => sequence.accept(frameOf(message)), reason);
};

export const accepting = (
  sequence: ProcessHostProtocolSequence,
  ...messages: readonly ProcessHostMessage[]
): ProcessHostProtocolSequence => {
  messages.forEach((message) => {
    sequence.accept(frameOf(message));
  });
  return sequence;
};

export const sequenceAfter = (
  ...messages: readonly ProcessHostMessage[]
): ProcessHostProtocolSequence =>
  accepting(new ProcessHostProtocolSequence(nonce), ...messages);

export const runningSequence = (): ProcessHostProtocolSequence => {
  const launched = launchPayload();
  return sequenceAfter(
    launchMessage(launched),
    preparedMessage(launched),
    startMessage,
    startedMessage(),
  );
};

export const terminalSequence = (): ProcessHostProtocolSequence => {
  const launched = terminalPayload();
  return sequenceAfter(
    launchMessage(launched),
    preparedMessage(launched),
    startMessage,
    startedMessage(terminalIdentity(1)),
  );
};

export const adoptedSequence = (
  lastOperation: number,
): ProcessHostProtocolSequence =>
  ProcessHostProtocolSequence.adopted({
    capabilityBitmap,
    nonce,
    selectedTier: "local_user_interactive_terminal",
    targetTriple: "linux-x64",
    terminal: terminalIdentity(lastOperation),
  });
