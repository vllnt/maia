import { describe, expect, it } from "vitest";

import {
  AUTHENTICATED_READINESS_P95_BUDGET_MS,
  NODE_BUNDLE_MAX_BYTES,
  startupBudgetVerdict,
  summarizeSamples,
} from "./benchmark-evidence.js";

const samples = (p95: number) => {
  const values = Array.from({ length: 30 }, (_, index) =>
    index >= 28 ? p95 : 1,
  );
  return summarizeSamples(values);
};

describe("startup budget verdict", () => {
  it("records the approved Node executable hard limit", () => {
    expect(NODE_BUNDLE_MAX_BYTES).toBe(3392 * 1024);
  });

  it("retains a fail verdict when authenticated readiness exceeds its ceiling", () => {
    const verdict = startupBudgetVerdict({
      authenticatedReadiness: samples(219.303_875),
      bootstrap: samples(80),
      cliStatus: samples(60),
      cliStatusOutputBytes: Array.from({ length: 30 }, () => 128),
      sdkStatus: samples(3),
      startupPhases: [],
    });
    expect(verdict.authenticatedReadiness).toBe("fail");
    expect(verdict.overall).toBe("fail");
    expect(219.303_875).toBeGreaterThan(AUTHENTICATED_READINESS_P95_BUDGET_MS);
  });

  it("does not treat a later passing distribution as erasure of the fail policy", () => {
    const later = startupBudgetVerdict({
      authenticatedReadiness: samples(111.49),
      bootstrap: samples(80),
      cliStatus: samples(60),
      cliStatusOutputBytes: Array.from({ length: 30 }, () => 128),
      sdkStatus: samples(3),
      startupPhases: [],
    });
    expect(later.authenticatedReadiness).toBe("pass");
    expect(later.overall).toBe("pass");
  });
});
