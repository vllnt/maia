import { describe, expect, it } from "vitest";

import type { ProcessContainmentTier } from "../../contract/index.js";
import {
  type ProcessHostMessage,
  processHostMessageType,
  type ProcessHostTargetTriple,
  type ProcessHostTerminalIdentity,
} from "../protocol/index.js";
import {
  closeAcknowledgement,
  closeOperation,
  resizeAcknowledgement,
  resizeOperation,
  signalAcknowledgement,
  signalOperation,
  startedMessage,
  terminalIdentity,
  type TerminalOperation,
  writeAcknowledgement,
  writeDigest,
  writeOperation,
} from "../testing/process-host-messages.js";

import { ProcessHostTerminalBinding } from "./terminal.js";

/** The target and tier a frame must match. */
type Where = {
  readonly target?: ProcessHostTargetTriple;
  readonly tier?: ProcessContainmentTier;
};

const darwinTerminal: Where = {
  target: "darwin-arm64",
  tier: "local_user_interactive_terminal",
};

type Answer = (identity: ProcessHostTerminalIdentity) => ProcessHostMessage;

const boundBinding = (
  last = terminalIdentity(1),
): ProcessHostTerminalBinding => {
  const binding = new ProcessHostTerminalBinding();
  binding.bind(last);
  return binding;
};

const accepts = (
  binding: ProcessHostTerminalBinding,
  message: ProcessHostMessage,
  where: Where = darwinTerminal,
): void => {
  expect(() => {
    binding.validate(message, where.target, where.tier);
  }).not.toThrow();
};

const refuses = (
  binding: ProcessHostTerminalBinding,
  message: ProcessHostMessage,
  where: Where = darwinTerminal,
): void => {
  expect(() => {
    binding.validate(message, where.target, where.tier);
  }).toThrow(
    expect.objectContaining({
      name: "ProcessHostProtocolError",
      reason: "receipt_invalid",
    }),
  );
};

/** An answer that does not match its request, in the way each row names. */
const wrongAnswers: readonly (readonly [string, TerminalOperation, Answer])[] =
  [
    ["a resize answered by a signal", resizeOperation, signalAcknowledgement],
    ["a signal answered by a resize", signalOperation, resizeAcknowledgement],
    ["a write answered by a close", writeOperation, closeAcknowledgement],
    ["a close answered by a write", closeOperation, writeAcknowledgement],
    [
      "a resize answered with other columns",
      resizeOperation,
      (identity) => resizeAcknowledgement(identity, 81),
    ],
    [
      "a resize answered with other rows",
      resizeOperation,
      (identity) => resizeAcknowledgement(identity, 80, 25),
    ],
    [
      "a signal answered with another signal",
      signalOperation,
      (identity) => signalAcknowledgement(identity, "terminate"),
    ],
    [
      "a write answered with another digest",
      writeOperation,
      (identity) =>
        writeAcknowledgement(identity, { sha256: writeDigest("b") }),
    ],
    [
      "a write answered with another input",
      writeOperation,
      (identity) => writeAcknowledgement(identity, { inputId: "input_other" }),
    ],
    [
      "a write answered with another input sequence",
      writeOperation,
      (identity) => writeAcknowledgement(identity, { inputSequence: 2 }),
    ],
    [
      "a write answered with another length",
      writeOperation,
      (identity) => writeAcknowledgement(identity, { byteLength: 2 }),
    ],
    [
      "an answer for another terminal",
      resizeOperation,
      (identity) =>
        resizeAcknowledgement({ ...identity, terminalId: "terminal_other" }),
    ],
    [
      "an answer for another generation",
      resizeOperation,
      (identity) => resizeAcknowledgement({ ...identity, generation: 2 }),
    ],
    [
      "an answer for another operation",
      resizeOperation,
      (identity) =>
        resizeAcknowledgement({
          ...identity,
          nativeOperationSequence: identity.nativeOperationSequence + 1,
        }),
    ],
  ];

describe("process-host Terminal binding", () => {
  it("leaves frames that are not about the Terminal alone", () => {
    const binding = new ProcessHostTerminalBinding();
    const start: ProcessHostMessage = { type: processHostMessageType.start };
    const { target: _target, ...noTarget } = darwinTerminal;
    accepts(binding, start, noTarget);
    binding.record(start);
    accepts(binding, startedMessage(), noTarget);
  });

  it("matches STARTED against the bound identity, and none against none", () => {
    const binding = boundBinding();
    accepts(binding, startedMessage(terminalIdentity(1)));
    [
      undefined,
      terminalIdentity(2),
      terminalIdentity(1, { generation: 2 }),
    ].forEach((terminal) => {
      refuses(binding, startedMessage(terminal));
    });
    refuses(
      new ProcessHostTerminalBinding(),
      startedMessage(terminalIdentity(1)),
    );
  });

  it("takes one request after another, each the next operation", () => {
    const binding = boundBinding();
    refuses(binding, closeOperation.request(terminalIdentity(3)));
    accepts(binding, resizeOperation.request(terminalIdentity(2)));
    binding.record(resizeOperation.request(terminalIdentity(2)));
    refuses(binding, resizeOperation.request(terminalIdentity(3)));
    binding.record(resizeAcknowledgement(terminalIdentity(2)));
    accepts(binding, closeOperation.request(terminalIdentity(3)));
  });

  it("refuses a request without a bound Terminal or outside its tier", () => {
    refuses(
      new ProcessHostTerminalBinding(),
      closeOperation.request(terminalIdentity(1)),
    );
    const binding = boundBinding();
    const others: readonly (ProcessContainmentTier | undefined)[] = [
      undefined,
      "vouched_runtime",
      "hard_containment",
    ];
    others.forEach((tier) => {
      refuses(binding, resizeOperation.request(terminalIdentity(2)), {
        ...darwinTerminal,
        tier,
      });
    });
  });

  it.each([
    ["a skipped operation", terminalIdentity(3)],
    ["a repeated operation", terminalIdentity(1)],
    ["another terminal", terminalIdentity(2, { terminalId: "terminal_other" })],
    ["another generation", terminalIdentity(2, { generation: 2 })],
  ] as const)(
    "refuses a request for %s and still takes the next operation",
    (_name, identity) => {
      const binding = boundBinding();
      [closeOperation, resizeOperation].forEach((operation) => {
        refuses(binding, operation.request(identity));
      });
      accepts(binding, resizeOperation.request(terminalIdentity(2)));
    },
  );

  it("refuses a request after the last operation number", () => {
    const binding = boundBinding(terminalIdentity(2_147_483_647));
    refuses(binding, closeOperation.request(terminalIdentity(2_147_483_648)));
  });

  it("matches an acknowledgement to the pending request only", () => {
    const binding = boundBinding();
    refuses(binding, resizeAcknowledgement(terminalIdentity(2)));
    binding.record(resizeOperation.request(terminalIdentity(2)));
    refuses(binding, resizeAcknowledgement(terminalIdentity(2), 80, 25));
    refuses(binding, closeAcknowledgement(terminalIdentity(2)));
    accepts(binding, resizeAcknowledgement(terminalIdentity(2)));
    binding.record(resizeAcknowledgement(terminalIdentity(2)));
    refuses(binding, resizeAcknowledgement(terminalIdentity(2)));
  });

  it.each([
    ["a resize", resizeOperation],
    ["a signal", signalOperation],
    ["a write", writeOperation],
    ["a close", closeOperation],
  ] as const)(
    "takes %s request and its matching acknowledgement, then the next operation",
    (_name, operation) => {
      const binding = boundBinding();
      const identity = terminalIdentity(2);
      accepts(binding, operation.request(identity));
      binding.record(operation.request(identity));
      accepts(binding, operation.acknowledge(identity));
      binding.record(operation.acknowledge(identity));
      accepts(binding, resizeOperation.request(terminalIdentity(3)));
    },
  );

  it.each(wrongAnswers)(
    "refuses %s and keeps the request pending",
    (_name, operation, wrongAnswer) => {
      const binding = boundBinding();
      const identity = terminalIdentity(2);
      binding.record(operation.request(identity));
      refuses(binding, wrongAnswer(identity));
      accepts(binding, operation.acknowledge(identity));
    },
  );

  it.each([
    { name: "a darwin-arm64 target", target: "darwin-arm64" as const },
    { name: "a linux-x64 target", target: "linux-x64" as const },
  ])("proves a close on $name only in the Terminal tier", ({ target }) => {
    const binding = boundBinding();
    binding.record(closeOperation.request(terminalIdentity(2)));
    accepts(binding, closeAcknowledgement(terminalIdentity(2)), {
      ...darwinTerminal,
      target,
    });
    refuses(binding, closeAcknowledgement(terminalIdentity(2)), {
      target,
      tier: "vouched_runtime",
    });
  });

  it("refuses a close proof for a target without Terminal support", () => {
    const binding = boundBinding();
    binding.record(closeOperation.request(terminalIdentity(2)));
    refuses(binding, closeAcknowledgement(terminalIdentity(2)), {
      ...darwinTerminal,
      target: "win32-x64",
    });
    const { target: _target, ...noTarget } = darwinTerminal;
    refuses(binding, closeAcknowledgement(terminalIdentity(2)), noTarget);
  });
});
