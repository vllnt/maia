import { describe, expect, it } from "vitest";

import * as contract from "./contract.js";
import { BOARD_FEATURE } from "./feature.js";
import * as messageOperations from "./operations/message/index.js";
import * as ownerOperations from "./operations/owner/index.js";
import * as taskOperations from "./operations/task/index.js";

const operationFiles = [
  ...Object.values(taskOperations),
  ...Object.values(ownerOperations),
  ...Object.values(messageOperations),
];

describe("board feature", () => {
  it("lists its 21 operations in registry order", () => {
    expect(BOARD_FEATURE.operations.map(({ method }) => method)).toEqual([
      "board.task.create",
      "board.task.plan",
      "board.task.claim",
      "board.task.renew",
      "board.task.release",
      "board.task.complete",
      "board.task.fail",
      "board.task.cancel",
      "board.task.reopen",
      "board.task.assign",
      "board.task.promote",
      "board.task.needs.replace",
      "board.task.update",
      "board.task.delegate.preview",
      "board.task.delegate.confirm",
      "board.task.list",
      "board.task.show",
      "board.message.post",
      "board.message.reply",
      "board.path.read",
      "board.thread.show",
    ]);
  });

  it("holds each operation file's descriptor itself, once, and no other", () => {
    expect(new Set(operationFiles).size).toBe(BOARD_FEATURE.operations.length);
    operationFiles.forEach((operation) => {
      expect(BOARD_FEATURE.operations).toContain(operation);
    });
  });

  it("names each operation's request and result schemas in the board contract", () => {
    BOARD_FEATURE.operations.forEach(({ method }) => {
      const stem = method
        .split(/[.-]/u)
        .map((word, index) =>
          index === 0
            ? word
            : `${word.charAt(0).toUpperCase()}${word.slice(1)}`,
        )
        .join("");
      expect(contract).toHaveProperty(`${stem}ParametersSchema`);
      expect(contract).toHaveProperty(`${stem}ResultSchema`);
    });
  });
});
