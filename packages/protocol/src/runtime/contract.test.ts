import { describe, expect, it } from "vitest";

import { localNodeRequestPayloadSchema } from "../local-node/contract.js";

import {
  runtimeProbeParametersSchema,
  runtimeProbeResultSchema,
} from "./contract.js";

describe("runtime probe contract", () => {
  it("accepts the bounded Codex request and ready result", () => {
    expect(runtimeProbeParametersSchema.parse({ runtime: "codex" })).toEqual({
      runtime: "codex",
    });
    expect(
      localNodeRequestPayloadSchema.parse({
        method: "runtime.probe",
        parameters: { runtime: "codex" },
      }),
    ).toEqual({
      method: "runtime.probe",
      parameters: { runtime: "codex" },
    });
    expect(
      runtimeProbeResultSchema.safeParse({
        adapter: "codex-app-server",
        executableVersion: "0.147.0",
        handshakeMilliseconds: 18,
        method: "runtime.probe",
        platform: { family: "unix", os: "macos" },
        runtime: "codex",
        schemaVersion: 1,
        status: "ready",
        transport: "stdio-jsonl",
      }).success,
    ).toBe(true);
  });

  it("rejects unsupported runtimes, excess input, and invalid result bounds", () => {
    expect(
      runtimeProbeParametersSchema.safeParse({ runtime: "grok" }).success,
    ).toBe(false);
    expect(
      runtimeProbeParametersSchema.safeParse({
        runtime: "codex",
        unexpected: true,
      }).success,
    ).toBe(false);
    expect(
      runtimeProbeResultSchema.safeParse({
        adapter: "codex-app-server",
        executableVersion: "0.147.0",
        handshakeMilliseconds: 5001,
        method: "runtime.probe",
        platform: { family: "unix", os: "macos" },
        runtime: "codex",
        schemaVersion: 1,
        status: "ready",
        transport: "stdio-jsonl",
      }).success,
    ).toBe(false);
  });

  it("accepts only the request-scoped no-model Pi RPC probe", () => {
    const parameters = { runtime: "pi-rpc" } as const;
    const result = {
      adapter: "pi-rpc",
      authority: {
        modelTurn: false,
        ownerKind: "pi-rpc-probe",
        prompt: false,
        scope: "request",
        session: false,
        tools: false,
        workspace: false,
      },
      automaticCompactionEnabled: false,
      automaticRetryEnabled: false,
      executableVersion: "0.52.9",
      handshakeMilliseconds: 22,
      method: "runtime.probe",
      operations: ["set_auto_retry", "set_auto_compaction", "get_state"],
      platform: { family: "unix", os: "macos" },
      releaseQualified: false,
      runtime: "pi",
      schemaVersion: 1,
      status: "ready",
      transport: "stdio-jsonl",
    } as const;
    const {
      automaticCompactionEnabled: _automaticCompactionEnabled,
      automaticRetryEnabled: _automaticRetryEnabled,
      executableVersion: _executableVersion,
      handshakeMilliseconds: _handshakeMilliseconds,
      platform: _platform,
      ...unavailableResult
    } = result;
    const {
      automaticCompactionEnabled: _incompatibleAutomaticCompactionEnabled,
      automaticRetryEnabled: _incompatibleAutomaticRetryEnabled,
      handshakeMilliseconds: _incompatibleHandshakeMilliseconds,
      platform: _incompatiblePlatform,
      ...incompatibleResult
    } = result;

    expect(runtimeProbeParametersSchema.parse(parameters)).toEqual(parameters);
    expect(
      localNodeRequestPayloadSchema.parse({
        method: "runtime.probe",
        parameters,
      }),
    ).toEqual({ method: "runtime.probe", parameters });
    expect(runtimeProbeResultSchema.parse(result)).toEqual(result);
    expect(
      runtimeProbeResultSchema.safeParse({
        ...unavailableResult,
        reason: "integration_not_authorized",
        status: "unavailable",
      }).success,
    ).toBe(true);
    expect(
      runtimeProbeResultSchema.safeParse({
        ...incompatibleResult,
        reason: "handshake_failed",
        status: "incompatible",
      }).success,
    ).toBe(true);

    [
      { authority: { ...result.authority, modelTurn: true } },
      { authority: { ...result.authority, session: true } },
      { operations: ["get_state"] },
      { releaseQualified: true },
      { runtime: "pi-rpc" },
      { reason: "handshake_failed" },
      { reason: "handshake_failed", status: "incompatible" },
      {
        reason: "integration_not_authorized",
        status: "unavailable",
      },
    ].forEach((drift) => {
      expect(
        runtimeProbeResultSchema.safeParse({ ...result, ...drift }).success,
      ).toBe(false);
    });
  });
});
