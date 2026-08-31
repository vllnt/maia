import {
  type LocalNodeEndpoint,
  type LocalNodeRequestChannel,
  localNodeRequestChannel,
  localNodeRequestPayloadSchema,
  type ProtocolRequestEnvelope,
} from "@maiaos/protocol";
import * as Semaphore from "effect/Semaphore";

const MAX_CONTROL_IN_FLIGHT_REQUESTS = 2;
const MAX_ORDINARY_IN_FLIGHT_REQUESTS = 8;

export type LocalNodeTransportOptions = {
  readonly controlEndpoint?: LocalNodeEndpoint;
  readonly credentialPath: string;
  readonly endpoint: LocalNodeEndpoint;
};

const requestChannel = (
  envelope: ProtocolRequestEnvelope<unknown>,
): LocalNodeRequestChannel => {
  const request = localNodeRequestPayloadSchema.safeParse(envelope.payload);
  return request.success ? localNodeRequestChannel(request.data) : "ordinary";
};

/** @internal */
export const createLocalNodeTransportChannels = (
  options: LocalNodeTransportOptions,
) => {
  const ordinaryConcurrency = Semaphore.makeUnsafe(
    MAX_ORDINARY_IN_FLIGHT_REQUESTS,
  );
  const controlConcurrency = Semaphore.makeUnsafe(
    MAX_CONTROL_IN_FLIGHT_REQUESTS,
  );
  return (envelope: ProtocolRequestEnvelope<unknown>) => {
    const channel = requestChannel(envelope);
    return {
      channel,
      concurrency:
        channel === "control" && options.controlEndpoint !== undefined
          ? controlConcurrency
          : ordinaryConcurrency,
    };
  };
};
