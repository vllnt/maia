import {
  type BoardErrorCode,
  EXECUTOR_HOST_ERROR_CODES,
  ROUTINE_ERROR_CODES,
} from "@maiaos/protocol";
import { describe, expect, it } from "vitest";

import { statusCode } from "./answer-status.js";

/** A stale or wrong-state change, a lost claim and an empty claim answer 409; input the board cannot take answers 422. */
const BOARD_ANSWERS: readonly (readonly [BoardErrorCode, number])[] = [
  ["board_ledger_owned", 409],
  ["board_limit_exceeded", 422],
  ["board_needs_invalid", 422],
  ["board_no_ready_task", 409],
  ["board_plan_invalid", 422],
  ["board_revision_conflict", 409],
  ["board_state_conflict", 409],
  ["board_task_assigned", 409],
  ["claim_lost", 409],
];

describe("the status of an answer", () => {
  it.each(ROUTINE_ERROR_CODES)(
    "answers the routine refusal %s as a refusal, never a server fault",
    (code) => {
      expect(statusCode(code)).toBeGreaterThanOrEqual(400);
      expect(statusCode(code)).toBeLessThan(500);
    },
  );

  it.each(BOARD_ANSWERS)(
    "answers the board refusal %s with %i, never a server fault",
    (code, status) => {
      expect(statusCode(code)).toBe(status);
    },
  );

  it.each(Object.values(EXECUTOR_HOST_ERROR_CODES))(
    "answers the host refusal %s as unavailable (503), never a server fault",
    (code) => {
      expect(statusCode(code)).toBe(503);
    },
  );

  it("answers an unknown code as a server fault", () => {
    expect(statusCode("internal_error")).toBe(500);
  });
});
