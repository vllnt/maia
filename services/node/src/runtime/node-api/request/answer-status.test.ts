import {
  EXECUTOR_HOST_ERROR_CODES,
  ROUTINE_ERROR_CODES,
} from "@maiaos/protocol";
import { describe, expect, it } from "vitest";

import { statusCode } from "./answer-status.js";

describe("the status of an answer", () => {
  it.each(ROUTINE_ERROR_CODES)(
    "answers the routine refusal %s as a refusal, never a server fault",
    (code) => {
      expect(statusCode(code)).toBeGreaterThanOrEqual(400);
      expect(statusCode(code)).toBeLessThan(500);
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
