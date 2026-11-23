import { makeNodeStatusClientService } from "@maiaos/client-core/node-status";
import { PresentationError } from "@maiaos/client-core/presentation";
import {
  attemptRead,
  makeRecordsLayer,
  type ReadOptions,
  type RecordsApi,
} from "@maiaos/client-core/records";
import {
  createLocalNodeClient,
  type LocalNodeClient,
  type MaiaTransport,
  type Project,
  type Session,
} from "@maiaos/sdk";
import { Effect, type Layer } from "effect";

import { type Fault, faultOf } from "./fault.js";
import { watchSkew } from "./skew.js";

/** The largest page the Node serves for a list. */
const PAGE_SIZE = 100;

/** What the screens read besides the records views. */
export type HostReads = {
  /** The records reads the records views run on. */
  readonly layer: Layer.Layer<RecordsApi>;
  /** The first page of the Node's Projects. */
  readonly projects: Effect.Effect<readonly Project[], Fault>;
  /** The first page of the Sessions of one Project. */
  readonly sessions: (
    projectId: string,
  ) => Effect.Effect<readonly Session[], Fault>;
};

/** One bounded read of the Node as an Effect that fails with the screen's word for the failure. */
const read = <TResult>(
  request: (options: ReadOptions) => Promise<TResult>,
): Effect.Effect<TResult, Fault> =>
  attemptRead(request).pipe(Effect.mapError(faultOf));

/** The process instance that answers `node.status`, or why none does. */
const instanceOf = (client: LocalNodeClient) =>
  makeNodeStatusClientService(client)
    .read()
    .pipe(
      Effect.map(({ instanceId }) => instanceId),
      Effect.mapError(
        ({ reason }) =>
          new PresentationError(reason === "denied" ? "denied" : "offline"),
      ),
    );

/** The items of the first page of a list read. */
const firstPage = <TItem>(
  request: (
    options: ReadOptions,
  ) => Promise<{ readonly items: readonly TItem[] }>,
) => read(request).pipe(Effect.map(({ items }) => items));

/**
 * The reads of one host: the records views over the host's transport, and the
 * Project and Session lists. `onSkew` runs when the Node refuses this client's
 * protocol version, whichever read it refuses.
 */
export const makeHostReads = (
  transport: MaiaTransport,
  onSkew: () => void,
): HostReads => {
  const client = createLocalNodeClient(watchSkew(transport, onSkew));
  return {
    layer: makeRecordsLayer({ client, instance: instanceOf(client) }),
    projects: firstPage((options) =>
      client.listProjects({ limit: PAGE_SIZE }, options),
    ),
    sessions: (projectId) =>
      firstPage((options) =>
        client.listSessions({ limit: PAGE_SIZE, projectId }, options),
      ),
  };
};
