import { describe, expect, it } from "vitest";

import {
  BOARD_TASK_CLAIM_OPERATION,
  BOARD_TASK_COMPLETE_OPERATION,
  BOARD_TASK_FAIL_OPERATION,
  BOARD_TASK_RELEASE_OPERATION,
  BOARD_TASK_RENEW_OPERATION,
} from "./index.js";

const leaseOperations = [
  BOARD_TASK_CLAIM_OPERATION,
  BOARD_TASK_RENEW_OPERATION,
  BOARD_TASK_RELEASE_OPERATION,
  BOARD_TASK_COMPLETE_OPERATION,
  BOARD_TASK_FAIL_OPERATION,
];

describe("board task lease operations", () => {
  it("cover claiming, renewing, releasing, completing and failing a task", () => {
    expect(leaseOperations.map(({ method }) => method)).toEqual([
      "board.task.claim",
      "board.task.renew",
      "board.task.release",
      "board.task.complete",
      "board.task.fail",
    ]);
  });

  it("guard the task revision and receipt each reversible command", () => {
    leaseOperations.forEach(({ policy }) => {
      expect(policy.revisionGuard).toBe(true);
      expect(policy.risk).toBe("reversible");
      expect(policy.receipt).toBe("required");
      expect(policy.idempotency).toBe("command-id");
    });
  });
});
