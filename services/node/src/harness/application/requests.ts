import type {
  InstalledHarnessListResult,
  LocalNodeRequestPayload,
  RuntimeProbeResult,
} from "@maiaos/protocol";
import {
  INSTALLED_HARNESS_LIST_SCHEMA_VERSION,
  installedHarnessListResultSchema,
} from "@maiaos/protocol";
import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors.js";
import type { CodexRuntimeProbeService } from "../codex/service.js";
import type {
  InstalledHarnessInventoryObservation,
  InstalledHarnessScannerService,
} from "../installed/scan.js";
import type { PiRpcRuntimeProbeService } from "../pi-rpc/runtime-probe.js";

type HarnessRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: "harness.installed.list" | "runtime.probe" }
>;

export type HarnessRequestServices = {
  readonly codex: CodexRuntimeProbeService;
  readonly installed: InstalledHarnessScannerService;
  readonly piRpc?: PiRpcRuntimeProbeService;
};

const projectInventoryItem = (
  observation: InstalledHarnessInventoryObservation,
) => {
  const common = {
    authorized: false,
    displayName: observation.displayName,
    harnessId: observation.harnessId,
    selected: false,
  } as const;
  return observation.detected
    ? { ...common, detected: true, status: "detected" }
    : {
        ...common,
        detected: false,
        reason: observation.reason,
        status: observation.status,
      };
};

const projectInstalledHarnesses = Effect.fn(
  "Harness.projectInstalledHarnesses",
)(function* (
  observations: readonly InstalledHarnessInventoryObservation[],
): Effect.fn.Return<InstalledHarnessListResult, NodeRuntimeError> {
  const parsed = installedHarnessListResultSchema.safeParse({
    items: observations.map(projectInventoryItem),
    method: "harness.installed.list",
    schemaVersion: INSTALLED_HARNESS_LIST_SCHEMA_VERSION,
  });
  if (!parsed.success) {
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "internal_error",
        "The installed harness inventory could not be projected safely.",
      ),
    );
  }
  return parsed.data;
});

const executeRuntimeProbe = (
  services: HarnessRequestServices,
  context: {
    readonly commandId: string;
    readonly maiaVersion: string;
    readonly workingDirectory: string;
  },
  runtime: "codex" | "pi-rpc",
) => {
  if (runtime === "pi-rpc") {
    return services.piRpc === undefined
      ? Effect.fail(
          makeNodeRuntimeError(
            "command_not_implemented",
            "The Pi RPC runtime probe is not source-enabled by this node.",
          ),
        )
      : services.piRpc.probe(context.commandId, context.workingDirectory);
  }
  return services.codex.probe(
    context.commandId,
    context.maiaVersion,
    context.workingDirectory,
  );
};

export const executeHarnessRequest = Effect.fn("Harness.executeRequest")(
  function* (
    services: HarnessRequestServices,
    context: {
      readonly commandId: string;
      readonly maiaVersion: string;
      readonly workingDirectory: string;
    },
    request: HarnessRequest,
  ): Effect.fn.Return<
    InstalledHarnessListResult | RuntimeProbeResult,
    NodeRuntimeError
  > {
    if (request.method === "harness.installed.list") {
      return yield* projectInstalledHarnesses(yield* services.installed.scan());
    }
    return yield* executeRuntimeProbe(
      services,
      context,
      request.parameters.runtime,
    );
  },
);
