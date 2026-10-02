import {
  type PortLeaseAcquireParameters,
  type PortLeaseAcquireResult,
  portLeaseAcquireResultSchema,
  type PortLeaseListParameters,
  portLeaseListResultSchema,
  type PortLeaseReleaseParameters,
  portLeaseReleaseResultSchema,
  type PortLeaseRenewParameters,
  portLeaseRenewResultSchema,
} from "@maiaos/protocol";

import {
  type EffectClient,
  type LocalNodeEffectRequester,
  verifiedMutation,
} from "../request/effect.js";
import { MaiaClientError } from "../request/index.js";

import type { PortLeaseClient } from "./port-lease.js";

const requireMatch = (matches: boolean): void => {
  if (!matches)
    throw new MaiaClientError(
      "invalid_response",
      "The port lease response did not match the request.",
    );
};

const ownerMatches = (
  owner: PortLeaseAcquireResult["lease"]["owner"],
  sessionId: string | undefined,
): boolean =>
  sessionId === undefined
    ? owner.kind === "principal"
    : owner.kind === "session" && owner.sessionId === sessionId;

const parseAcquire = (value: unknown, input: PortLeaseAcquireParameters) => {
  const result = portLeaseAcquireResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.lease.purpose === input.purpose &&
      result.lease.ports.length === (input.count ?? 1) &&
      ownerMatches(result.lease.owner, input.sessionId),
  );
  return result;
};
const parseRenew = (value: unknown, input: PortLeaseRenewParameters) => {
  const result = portLeaseRenewResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.lease.leaseId === input.leaseId &&
      result.expectedRevision === input.expectedRevision,
  );
  return result;
};
const parseRelease = (value: unknown, input: PortLeaseReleaseParameters) => {
  const result = portLeaseReleaseResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.lease.leaseId === input.leaseId,
  );
  return result;
};
const parseList = (value: unknown, input: PortLeaseListParameters) => {
  const result = portLeaseListResultSchema.parse(value);
  const { afterCursor, limit, sessionId } = input;
  requireMatch(
    result.items.length <= limit &&
      (result.nextCursor === undefined || result.nextCursor !== afterCursor) &&
      (sessionId === undefined ||
        result.items.every((item) =>
          ownerMatches(item.lease.owner, sessionId),
        )),
  );
  return result;
};

const makePortLeaseMutations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): Omit<EffectClient<PortLeaseClient, TError>, "listPortLeases"> => ({
  acquirePortLease: (parameters, options) =>
    request(
      { method: "port.lease.acquire", parameters },
      { parse: (value) => parseAcquire(value, parameters) },
      options,
    ),
  releasePortLease: (parameters, options) =>
    request(
      { method: "port.lease.release", parameters },
      { parse: (value) => parseRelease(value, parameters) },
      options,
    ),
  renewPortLease: (parameters, options) =>
    request(
      { method: "port.lease.renew", parameters },
      { parse: (value) => parseRenew(value, parameters) },
      options,
    ),
});

/** Advisory port leases: a mutation with an unknown outcome reports `outcome_unknown`. */
export const makePortLeaseOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<PortLeaseClient, MaiaClientError | TError> => {
  const verified: LocalNodeEffectRequester<MaiaClientError | TError> = (
    payload,
    output,
    options,
  ) => verifiedMutation(request(payload, output, options), options);
  return {
    ...makePortLeaseMutations(verified),
    listPortLeases: (parameters, options) =>
      request(
        { method: "port.lease.list", parameters },
        { parse: (value) => parseList(value, parameters) },
        options,
      ),
  };
};
