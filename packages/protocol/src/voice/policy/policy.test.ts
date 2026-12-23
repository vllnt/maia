import { describe, expect, it } from "vitest";

import {
  MAX_VOICE_ORCHESTRATOR_CONTEXT_BYTES,
  MAX_VOICE_ORCHESTRATOR_SAFE_MESSAGE_BYTES,
  MAX_VOICE_ORCHESTRATOR_TOOL_CALLS,
  MAX_VOICE_ORCHESTRATOR_TOOL_OUTPUT_BYTES,
  MAX_VOICE_ORCHESTRATOR_TOOL_REQUEST_BYTES,
  MAX_VOICE_PI_RELAY_BODY_BYTES,
  VOICE_ORCHESTRATOR_ASK_AUTHORITY,
  VOICE_ORCHESTRATOR_OPERATION_BINDINGS,
  VOICE_ORCHESTRATOR_TOOL_NAME,
  VOICE_PI_RELAY_PROOF_TTL_MS,
} from "./policy.js";
import {
  VOICE_MANAGED_TURN_SCHEMA_VERSION,
  VOICE_ORCHESTRATOR_CONTEXT_SCHEMA_VERSION,
  VOICE_ORCHESTRATOR_TOOL_CALL_RESULT_SCHEMA_VERSION,
  VOICE_ORCHESTRATOR_TOOL_RESULT_SCHEMA_VERSION,
  VOICE_ORCHESTRATOR_TOOL_SCHEMA_VERSION,
  VOICE_SCHEMA_VERSION,
} from "./version.js";

describe("voice orchestrator bounds", () => {
  it("keeps every byte and call limit a positive integer", () => {
    [
      MAX_VOICE_ORCHESTRATOR_CONTEXT_BYTES,
      MAX_VOICE_ORCHESTRATOR_SAFE_MESSAGE_BYTES,
      MAX_VOICE_ORCHESTRATOR_TOOL_CALLS,
      MAX_VOICE_ORCHESTRATOR_TOOL_OUTPUT_BYTES,
      MAX_VOICE_ORCHESTRATOR_TOOL_REQUEST_BYTES,
      MAX_VOICE_PI_RELAY_BODY_BYTES,
    ].forEach((limit) => {
      expect(Number.isInteger(limit)).toBe(true);
      expect(limit).toBeGreaterThan(0);
    });
  });

  it("fits a safe message inside a tool output inside the context", () => {
    expect(MAX_VOICE_ORCHESTRATOR_SAFE_MESSAGE_BYTES).toBeLessThan(
      MAX_VOICE_ORCHESTRATOR_TOOL_OUTPUT_BYTES,
    );
    expect(MAX_VOICE_ORCHESTRATOR_TOOL_OUTPUT_BYTES).toBeLessThan(
      MAX_VOICE_ORCHESTRATOR_CONTEXT_BYTES,
    );
  });

  it("expires a relay proof within a minute", () => {
    expect(VOICE_PI_RELAY_PROOF_TTL_MS).toBeGreaterThan(0);
    expect(VOICE_PI_RELAY_PROOF_TTL_MS).toBeLessThanOrEqual(60_000);
  });
});

describe("voice orchestrator authority", () => {
  it("offers the model only ask and status through one tool operation", () => {
    expect(VOICE_ORCHESTRATOR_TOOL_NAME).toBe("maia");
    expect(
      VOICE_ORCHESTRATOR_OPERATION_BINDINGS.map(([action]) => action),
    ).toEqual(["ask", "status"]);
    VOICE_ORCHESTRATOR_OPERATION_BINDINGS.forEach(([, method]) => {
      expect(method).toBe("voice.orchestrator.tool.call");
    });
  });

  it("keeps ask behind a trusted client confirmation that is not release qualified", () => {
    expect(VOICE_ORCHESTRATOR_ASK_AUTHORITY).toEqual({
      applyMethod: "voice.pi.relay",
      confirmation: "trusted-client-required",
      effectClass: "external-uncertain",
      reconcileMethod: "voice.pi.relay.reconcile",
      releaseQualified: false,
    });
  });
});

describe("voice schema versions", () => {
  it("names each contract version after its contract", () => {
    [
      VOICE_MANAGED_TURN_SCHEMA_VERSION,
      VOICE_ORCHESTRATOR_CONTEXT_SCHEMA_VERSION,
      VOICE_ORCHESTRATOR_TOOL_CALL_RESULT_SCHEMA_VERSION,
      VOICE_ORCHESTRATOR_TOOL_RESULT_SCHEMA_VERSION,
    ].forEach((version) => {
      expect(version).toMatch(/^maia\.voice-[a-z-]+\/v\d+$/u);
    });
  });

  it("keeps the numeric versions positive integers", () => {
    [VOICE_ORCHESTRATOR_TOOL_SCHEMA_VERSION, VOICE_SCHEMA_VERSION].forEach(
      (version) => {
        expect(Number.isInteger(version)).toBe(true);
        expect(version).toBeGreaterThan(0);
      },
    );
  });
});
