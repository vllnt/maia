import type {
  ConnectionCapacitySetParameters,
  ConnectionCapacitySetResult,
  ConnectionCreateParameters,
  ConnectionCreateResult,
  ConnectionDetectParameters,
  ConnectionDetectResult,
  ConnectionGatewayCreateParameters,
  ConnectionGatewayCreateResult,
  ConnectionGrantListParameters,
  ConnectionGrantListResult,
  ConnectionGrantSetConfirmParameters,
  ConnectionGrantSetConfirmResult,
  ConnectionGrantSetPreviewParameters,
  ConnectionGrantSetPreviewResult,
  ConnectionListParameters,
  ConnectionListResult,
  ConnectionLoginStartParameters,
  ConnectionLoginStartResult,
  ConnectionModelsListParameters,
  ConnectionModelsListResult,
  ConnectionPoolListParameters,
  ConnectionPoolListResult,
  ConnectionPoolSetConfirmParameters,
  ConnectionPoolSetConfirmResult,
  ConnectionPoolSetPreviewParameters,
  ConnectionPoolSetPreviewResult,
  ConnectionShowParameters,
  ConnectionShowResult,
  ConnectionStateSetParameters,
  ConnectionStateSetResult,
  ConnectionSystemConfirmParameters,
  ConnectionSystemConfirmResult,
  ConnectionSystemPreviewParameters,
  ConnectionSystemPreviewResult,
  ConnectionUpkeepConfirmParameters,
  ConnectionUpkeepConfirmResult,
  ConnectionUpkeepPreviewParameters,
  ConnectionUpkeepPreviewResult,
  ConnectionUpkeepRefreshParameters,
  ConnectionUpkeepRefreshResult,
  ConnectionUsageShowParameters,
  ConnectionUsageShowResult,
  HarnessInstallConfirmParameters,
  HarnessInstallConfirmResult,
  HarnessInstallPreviewParameters,
  HarnessInstallPreviewResult,
  HarnessUpdateConfirmParameters,
  HarnessUpdateConfirmResult,
  HarnessUpdatePreviewParameters,
  HarnessUpdatePreviewResult,
} from "@maiaos/protocol";

import { fromPromiseRequester, toPromiseClient } from "../request/effect.js";
import type {
  LocalNodeRequester,
  LocalNodeRequestOptions,
} from "../request/index.js";

import { makeConnectionOperations } from "./effect.js";

export type ConnectionClient = {
  readonly confirmConnectionGrant: (
    parameters: ConnectionGrantSetConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ConnectionGrantSetConfirmResult>;
  /** Applies a previewed pool mode and member list for a Workspace or Project. */
  readonly confirmConnectionPool: (
    parameters: ConnectionPoolSetConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ConnectionPoolSetConfirmResult>;
  /** Sets the confirmed update policy of one vendor CLI and returns the receipt. */
  readonly confirmConnectionUpkeep: (
    parameters: ConnectionUpkeepConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ConnectionUpkeepConfirmResult>;
  /** Applies a previewed grant or revoke of one Connection to a Workspace or Project. */
  /** Runs a previewed CLI install, then approves the installed binary. */
  readonly confirmHarnessInstall: (
    parameters: HarnessInstallConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<HarnessInstallConfirmResult>;
  /** Runs a previewed CLI update, then approves the updated binary. */
  readonly confirmHarnessUpdate: (
    parameters: HarnessUpdateConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<HarnessUpdateConfirmResult>;
  /** Creates the confirmed system-default Connections and approves their executables. */
  readonly confirmSystemConnections: (
    parameters: ConnectionSystemConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ConnectionSystemConfirmResult>;
  readonly createConnection: (
    parameters: ConnectionCreateParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ConnectionCreateResult>;
  /** Stores a gateway with its API key, or with the Node environment variable that holds it; the result never carries the key. */
  readonly createGatewayConnection: (
    parameters: ConnectionGatewayCreateParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ConnectionGatewayCreateResult>;
  /** Reads the installed Claude Code and Codex CLIs as the Node sees them. */
  readonly detectConnections: (
    parameters: ConnectionDetectParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ConnectionDetectResult>;
  readonly listConnectionGrants: (
    parameters: ConnectionGrantListParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ConnectionGrantListResult>;
  readonly listConnectionModels: (
    parameters: ConnectionModelsListParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ConnectionModelsListResult>;
  readonly listConnectionPools: (
    parameters: ConnectionPoolListParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ConnectionPoolListResult>;
  readonly listConnections: (
    parameters: ConnectionListParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ConnectionListResult>;
  /** What a grant or revoke would change, bound to a short-lived proof. */
  readonly previewConnectionGrant: (
    parameters: ConnectionGrantSetPreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ConnectionGrantSetPreviewResult>;
  /** What a pool change would do, bound to a short-lived proof. */
  readonly previewConnectionPool: (
    parameters: ConnectionPoolSetPreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ConnectionPoolSetPreviewResult>;
  /** What an update-policy change would do, bound to a short-lived proof. */
  readonly previewConnectionUpkeep: (
    parameters: ConnectionUpkeepPreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ConnectionUpkeepPreviewResult>;
  /** The exact release and folder an install would use, or why there is none. */
  readonly previewHarnessInstall: (
    parameters: HarnessInstallPreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<HarnessInstallPreviewResult>;
  /** The exact release an update would install, or why there is none. */
  readonly previewHarnessUpdate: (
    parameters: HarnessUpdatePreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<HarnessUpdatePreviewResult>;
  /** What setup would create or reuse, bound to a short-lived proof. */
  readonly previewSystemConnections: (
    parameters: ConnectionSystemPreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ConnectionSystemPreviewResult>;
  /** Asks the public registry for the newest version of each CLI; advisory, changes nothing. */
  readonly refreshConnectionUpkeep: (
    parameters: ConnectionUpkeepRefreshParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ConnectionUpkeepRefreshResult>;
  readonly setConnectionCapacity: (
    parameters: ConnectionCapacitySetParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ConnectionCapacitySetResult>;
  readonly setConnectionState: (
    parameters: ConnectionStateSetParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ConnectionStateSetResult>;
  readonly showConnection: (
    parameters: ConnectionShowParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ConnectionShowResult>;
  readonly showConnectionUsage: (
    parameters: ConnectionUsageShowParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ConnectionUsageShowResult>;
  readonly startConnectionLogin: (
    parameters: ConnectionLoginStartParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ConnectionLoginStartResult>;
};
export const makeConnectionClient = (
  request: LocalNodeRequester,
): ConnectionClient =>
  toPromiseClient<ConnectionClient>(
    makeConnectionOperations(fromPromiseRequester(request)),
  );

export {
  type Connection,
  type ConnectionCapacitySetParameters,
  connectionCapacitySetParametersSchema,
  type ConnectionCapacitySetResult,
  connectionCapacitySetResultSchema,
  type ConnectionCreateParameters,
  connectionCreateParametersSchema,
  type ConnectionCreateResult,
  connectionCreateResultSchema,
  type ConnectionDetectParameters,
  connectionDetectParametersSchema,
  type ConnectionDetectResult,
  connectionDetectResultSchema,
  type ConnectionExecutor,
  connectionExecutorSchema,
  type ConnectionGatewayCreateParameters,
  connectionGatewayCreateParametersSchema,
  type ConnectionGatewayCreateResult,
  connectionGatewayCreateResultSchema,
  type ConnectionGrant,
  type ConnectionGrantListParameters,
  connectionGrantListParametersSchema,
  type ConnectionGrantListResult,
  connectionGrantListResultSchema,
  connectionGrantSchema,
  type ConnectionGrantSetConfirmParameters,
  connectionGrantSetConfirmParametersSchema,
  type ConnectionGrantSetConfirmResult,
  connectionGrantSetConfirmResultSchema,
  type ConnectionGrantSetPreviewParameters,
  connectionGrantSetPreviewParametersSchema,
  type ConnectionGrantSetPreviewResult,
  connectionGrantSetPreviewResultSchema,
  type ConnectionListParameters,
  connectionListParametersSchema,
  type ConnectionListResult,
  connectionListResultSchema,
  type ConnectionLoginStartParameters,
  connectionLoginStartParametersSchema,
  type ConnectionLoginStartResult,
  connectionLoginStartResultSchema,
  type ConnectionModelId,
  connectionModelIdSchema,
  type ConnectionModelsListParameters,
  connectionModelsListParametersSchema,
  type ConnectionModelsListResult,
  connectionModelsListResultSchema,
  type ConnectionPool,
  type ConnectionPoolListParameters,
  connectionPoolListParametersSchema,
  type ConnectionPoolListResult,
  connectionPoolListResultSchema,
  connectionPoolSchema,
  type ConnectionPoolSetConfirmParameters,
  connectionPoolSetConfirmParametersSchema,
  type ConnectionPoolSetConfirmResult,
  connectionPoolSetConfirmResultSchema,
  type ConnectionPoolSetPreviewParameters,
  connectionPoolSetPreviewParametersSchema,
  type ConnectionPoolSetPreviewResult,
  connectionPoolSetPreviewResultSchema,
  connectionSchema,
  type ConnectionScope,
  connectionScopeSchema,
  type ConnectionShowParameters,
  connectionShowParametersSchema,
  type ConnectionShowResult,
  connectionShowResultSchema,
  type ConnectionStateSetParameters,
  connectionStateSetParametersSchema,
  type ConnectionStateSetResult,
  connectionStateSetResultSchema,
  type ConnectionSystemConfirmParameters,
  connectionSystemConfirmParametersSchema,
  type ConnectionSystemConfirmResult,
  connectionSystemConfirmResultSchema,
  type ConnectionSystemPreviewParameters,
  connectionSystemPreviewParametersSchema,
  type ConnectionSystemPreviewResult,
  connectionSystemPreviewResultSchema,
  type ConnectionUpkeepConfirmParameters,
  connectionUpkeepConfirmParametersSchema,
  type ConnectionUpkeepConfirmResult,
  connectionUpkeepConfirmResultSchema,
  type ConnectionUpkeepPreviewParameters,
  connectionUpkeepPreviewParametersSchema,
  type ConnectionUpkeepPreviewResult,
  connectionUpkeepPreviewResultSchema,
  type ConnectionUpkeepRefreshParameters,
  connectionUpkeepRefreshParametersSchema,
  type ConnectionUpkeepRefreshResult,
  connectionUpkeepRefreshResultSchema,
  type ConnectionUsage,
  connectionUsageSchema,
  type ConnectionUsageShowParameters,
  connectionUsageShowParametersSchema,
  type ConnectionUsageShowResult,
  connectionUsageShowResultSchema,
  type DetectedExecutor,
  detectedExecutorSchema,
  MAX_CONNECTION_MODELS,
  MAX_CONNECTION_PAGE_SIZE,
  MAX_CONNECTION_POOL_MEMBERS,
  MAX_CONNECTION_SESSIONS,
  MAX_CONNECTION_USAGE_WINDOWS,
  MAX_GATEWAY_BASE_URL_LENGTH,
} from "@maiaos/protocol";
