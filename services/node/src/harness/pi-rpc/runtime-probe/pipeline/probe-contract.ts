import type { PiRpcRuntimeProbeResult } from "@maiaos/protocol";
import type { Effect } from "effect";

import type { NodeRuntimeError } from "../../../../runtime/errors/index.js";
import {
  type ProcessResourceManagerService,
  processResourcePolicy,
} from "../../../../runtime/process/resource/contract/index.js";
import type { NodeDatabaseResource } from "../../../../storage/database/index.js";
import type { InstalledHarnessScannerService } from "../../../installed/index.js";
import type { PiRpcAuthorizationProjection } from "../../authorization/index.js";

export const piRpcPublicProbeProcessPolicy = Object.freeze({
  limits: {
    maximumCpuTimeMilliseconds: 5000,
    maximumMemoryBytes: 512 * 1024 * 1024,
    maximumProcessCount: 8,
    maximumWallTimeMilliseconds: 7000,
  },
  streamLimits: {
    maximumDataChunkBytes: 16 * 1024,
    maximumPendingInputBytes: 64 * 1024,
    maximumPendingOutputBytes: processResourcePolicy.maximumPendingOutputBytes,
  },
} as const);

export type PiRpcRuntimeProbeService = {
  readonly probe: (
    commandId: string,
    nodePrivateRoot: string,
  ) => Effect.Effect<PiRpcRuntimeProbeResult, NodeRuntimeError>;
};

export type PiRpcRuntimeProbeApplication = {
  readonly database: NodeDatabaseResource;
  readonly installedHarnesses: InstalledHarnessScannerService;
  readonly manager: ProcessResourceManagerService;
};

export type AuthorizedProbeInput = {
  readonly application: PiRpcRuntimeProbeApplication;
  readonly authorization: PiRpcAuthorizationProjection;
  readonly commandId: string;
  readonly nodePrivateRoot: string;
  readonly selectedPiExecutablePath: string;
};
