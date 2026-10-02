import type {
  PortLeaseAcquireParameters,
  PortLeaseAcquireResult,
  PortLeaseListParameters,
  PortLeaseListResult,
  PortLeaseReleaseParameters,
  PortLeaseReleaseResult,
  PortLeaseRenewParameters,
  PortLeaseRenewResult,
} from "@maiaos/protocol";

import { fromPromiseRequester, toPromiseClient } from "../request/effect.js";
import type {
  LocalNodeRequester,
  LocalNodeRequestOptions,
} from "../request/index.js";

import { makePortLeaseOperations } from "./effect.js";

export type PortLeaseClient = {
  readonly acquirePortLease: (
    parameters: PortLeaseAcquireParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<PortLeaseAcquireResult>;
  readonly listPortLeases: (
    parameters: PortLeaseListParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<PortLeaseListResult>;
  readonly releasePortLease: (
    parameters: PortLeaseReleaseParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<PortLeaseReleaseResult>;
  readonly renewPortLease: (
    parameters: PortLeaseRenewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<PortLeaseRenewResult>;
};

export const makePortLeaseClient = (
  request: LocalNodeRequester,
): PortLeaseClient =>
  toPromiseClient<PortLeaseClient>(
    makePortLeaseOperations(fromPromiseRequester(request)),
  );

export {
  MAX_PORT_LEASE_COUNT,
  MAX_PORT_LEASE_PAGE_SIZE,
  PORT_LEASE_ERROR_CODES,
  PORT_LEASE_SCHEMA_VERSION,
  type PortLease,
  type PortLeaseAcquireParameters,
  portLeaseAcquireParametersSchema,
  type PortLeaseAcquireResult,
  portLeaseAcquireResultSchema,
  type PortLeaseErrorCode,
  type PortLeaseListParameters,
  portLeaseListParametersSchema,
  type PortLeaseListResult,
  portLeaseListResultSchema,
  type PortLeaseOwner,
  type PortLeaseReleaseParameters,
  portLeaseReleaseParametersSchema,
  type PortLeaseReleaseResult,
  portLeaseReleaseResultSchema,
  type PortLeaseRenewParameters,
  portLeaseRenewParametersSchema,
  type PortLeaseRenewResult,
  portLeaseRenewResultSchema,
  portLeaseSchema,
} from "@maiaos/protocol";
