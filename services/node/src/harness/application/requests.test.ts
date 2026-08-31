import type { RuntimeProbeResult } from "@maiaos/protocol";
import { Deferred, Effect, Fiber } from "effect";
import { describe, expect, it } from "vitest";

import type { CodexRuntimeService } from "../codex/service.js";
import type {
  InstalledHarnessInventoryObservation,
  InstalledHarnessScannerService,
} from "../installed/scan.js";
import type { PiRpcRuntimeProbeService } from "../pi-rpc/runtime-probe.js";

import { executeHarnessRequest } from "./requests.js";

const observations = [
  {
    authorized: false,
    detected: true,
    displayName: "Codex",
    harnessId: "codex",
    selected: false,
    status: "detected",
  },
  {
    authorized: false,
    detected: false,
    displayName: "Cursor",
    harnessId: "cursor",
    reason: "executable_not_found",
    selected: false,
    status: "not_detected",
  },
  {
    authorized: false,
    detected: false,
    displayName: "Grok",
    harnessId: "grok",
    reason: "executable_not_found",
    selected: false,
    status: "not_detected",
  },
  {
    authorized: false,
    detected: false,
    displayName: "Mistral Vibe",
    harnessId: "mistral-vibe",
    reason: "platform_unsupported",
    selected: false,
    status: "unsupported",
  },
  {
    authorized: false,
    detected: false,
    displayName: "Pi",
    harnessId: "pi",
    reason: "permission_denied",
    selected: false,
    status: "indeterminate",
  },
] as const satisfies readonly InstalledHarnessInventoryObservation[];

const context = {
  commandId: "inventory_application_test",
  maiaVersion: "0.0.0-test",
  workingDirectory: "/must-not-be-used",
};

const inaccessible = (): never => {
  throw new Error("Installed inventory touched an unrelated harness service.");
};

const inaccessibleCodex: CodexRuntimeService = {
  activateSession: () => inaccessible(),
  probe: () => inaccessible(),
  wakeSession: () => inaccessible(),
};

const inventoryRequest = {
  method: "harness.installed.list",
  parameters: {},
} as const;

describe("installed harness application request", () => {
  it("returns only the exact schema-v2 five-item projection", async () => {
    const hidden = observations.map((observation) => ({
      ...observation,
      executablePath: "/secret/bin/harness",
      fileIdentity: "device:inode",
      rawError: "secret failure",
    })) as unknown as readonly InstalledHarnessInventoryObservation[];
    const installed: InstalledHarnessScannerService = {
      scan: () => Effect.succeed(hidden),
    };

    const result = await Effect.runPromise(
      executeHarnessRequest(
        { codex: inaccessibleCodex, installed },
        context,
        inventoryRequest,
      ),
    );

    expect(result).toEqual({
      items: observations,
      method: "harness.installed.list",
      schemaVersion: 2,
    });
    expect(JSON.stringify(result)).not.toMatch(
      /secret|executablePath|fileIdentity|rawError|\/must-not-be-used/u,
    );
  });

  it("fails closed with a redacted typed error for an impossible scanner projection", async () => {
    const installed: InstalledHarnessScannerService = {
      scan: () => Effect.succeed(observations.slice(0, 3)),
    };

    const failure = await Effect.runPromise(
      executeHarnessRequest(
        { codex: inaccessibleCodex, installed },
        context,
        inventoryRequest,
      ).pipe(Effect.flip),
    );

    expect(failure).toMatchObject({ code: "internal_error", retryable: false });
    expect(failure.message).toBe(
      "The installed harness inventory could not be projected safely.",
    );
  });

  it.each([
    "deadline_exceeded",
    "path_invalid",
    "path_unsafe",
    "permission_denied",
  ] as const)("preserves the safe indeterminate %s mapping", async (reason) => {
    const mapped = observations.map((observation) =>
      observation.harnessId === "pi"
        ? {
            ...observation,
            detected: false as const,
            reason,
            status: "indeterminate" as const,
          }
        : observation,
    ) satisfies readonly InstalledHarnessInventoryObservation[];
    const installed: InstalledHarnessScannerService = {
      scan: () => Effect.succeed(mapped),
    };

    const result = await Effect.runPromise(
      executeHarnessRequest(
        { codex: inaccessibleCodex, installed },
        context,
        inventoryRequest,
      ),
    );

    expect(result).toMatchObject({
      items: [
        {},
        {},
        {},
        {},
        { detected: false, harnessId: "pi", reason, status: "indeterminate" },
      ],
    });
  });

  it("rejects a scanner status/reason pair outside the protocol schema", async () => {
    const invalid = observations.map((observation) =>
      observation.harnessId === "grok"
        ? { ...observation, reason: "platform_unsupported" }
        : observation,
    ) as unknown as readonly InstalledHarnessInventoryObservation[];
    const installed: InstalledHarnessScannerService = {
      scan: () => Effect.succeed(invalid),
    };

    const failure = await Effect.runPromise(
      executeHarnessRequest(
        { codex: inaccessibleCodex, installed },
        context,
        inventoryRequest,
      ).pipe(Effect.flip),
    );

    expect(failure).toMatchObject({ code: "internal_error", retryable: false });
    expect(JSON.stringify(failure)).not.toContain("platform_unsupported");
  });

  it("preserves runtime.probe routing without touching inventory", async () => {
    const probeResult: RuntimeProbeResult = {
      adapter: "codex-app-server",
      executableVersion: "0.147.0",
      handshakeMilliseconds: 1,
      method: "runtime.probe",
      platform: { family: "unix", os: "macos" },
      runtime: "codex",
      schemaVersion: 1,
      status: "ready",
      transport: "stdio-jsonl",
    };
    const codex: CodexRuntimeService = {
      activateSession: () => inaccessible(),
      probe: (commandId, maiaVersion, workingDirectory) => {
        expect({ commandId, maiaVersion, workingDirectory }).toEqual(context);
        return Effect.succeed(probeResult);
      },
      wakeSession: () => inaccessible(),
    };
    const installed: InstalledHarnessScannerService = {
      scan: () => inaccessible(),
    };

    await expect(
      Effect.runPromise(
        executeHarnessRequest({ codex, installed }, context, {
          method: "runtime.probe",
          parameters: { runtime: "codex" },
        }),
      ),
    ).resolves.toEqual(probeResult);
  });

  it("routes a Pi RPC probe only to the request-scoped Pi service", async () => {
    const probeResult: RuntimeProbeResult = {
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
      executableVersion: "0.52.3",
      handshakeMilliseconds: 2,
      method: "runtime.probe",
      operations: ["set_auto_retry", "set_auto_compaction", "get_state"],
      platform: { family: "unix", os: "macos" },
      releaseQualified: false,
      runtime: "pi",
      schemaVersion: 1,
      status: "ready",
      transport: "stdio-jsonl",
    };
    const piRpc: PiRpcRuntimeProbeService = {
      probe: (commandId, nodePrivateRoot) => {
        expect({ commandId, nodePrivateRoot }).toEqual({
          commandId: context.commandId,
          nodePrivateRoot: context.workingDirectory,
        });
        return Effect.succeed(probeResult);
      },
    };
    const installed: InstalledHarnessScannerService = {
      scan: () => inaccessible(),
    };

    await expect(
      Effect.runPromise(
        executeHarnessRequest(
          { codex: inaccessibleCodex, installed, piRpc },
          context,
          {
            method: "runtime.probe",
            parameters: { runtime: "pi-rpc" },
          },
        ),
      ),
    ).resolves.toEqual(probeResult);
  });

  it("propagates cancellation into the scanner", async () => {
    const interrupted = await Effect.runPromise(
      Effect.gen(function* () {
        const started = yield* Deferred.make<true>();
        const interrupted = yield* Deferred.make<true>();
        const installed: InstalledHarnessScannerService = {
          scan: () =>
            Deferred.succeed(started, true).pipe(
              Effect.andThen(Effect.never),
              Effect.onInterrupt(() => Deferred.succeed(interrupted, true)),
            ),
        };
        const fiber = yield* Effect.forkChild(
          executeHarnessRequest(
            { codex: inaccessibleCodex, installed },
            context,
            inventoryRequest,
          ),
        );
        yield* Deferred.await(started);
        yield* Fiber.interrupt(fiber);
        return yield* Deferred.await(interrupted);
      }),
    );

    expect(interrupted).toBe(true);
  });
});
