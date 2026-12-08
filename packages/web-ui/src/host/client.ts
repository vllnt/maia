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
  createMaiaClient,
  type LocalNodeClient,
  type LocalNodeRequestOptions,
  type MaiaClient,
  type MaiaTransport,
  type Project,
  type Session,
} from "@maiaos/sdk";
import { Effect, type Layer, Schema } from "effect";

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

/**
 * One bounded read of the Node as an Effect that fails with the screen's word
 * for the failure (`denied`, `not_found`, `offline` or `unavailable`). Pass an SDK read and
 * hand its options on: `readOnce((options) => client.listProjects(query, options))`.
 * The read has a deadline, and it aborts if the caller interrupts the Effect.
 */
export const readOnce = <TResult>(
  request: (options: ReadOptions) => Promise<TResult>,
): Effect.Effect<TResult, Fault> =>
  attemptRead(request).pipe(Effect.mapError(faultOf));

/** The name the Node gives itself: the profile its `node.status` reports, or why it did not say. */
export const nodeNameOf = (client: LocalNodeClient) =>
  makeNodeStatusClientService(client)
    .read()
    .pipe(Effect.map(({ profile }) => profile));

/** The process instance that answers `node.status`, or why none does. */
export const instanceOf = (client: LocalNodeClient) =>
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
) => readOnce(request).pipe(Effect.map(({ items }) => items));

/** One operation the SDK has no typed method for yet, and the Effect Schema of its result. */
export type HostOperation<TResult> = {
  readonly method: string;
  readonly parameters: object;
  readonly result: Schema.Decoder<TResult>;
};

/**
 * `PENDING`: sends one operation the SDK has no typed method for yet, and
 * decodes the Node's result with the operation's `result` schema, so the
 * screen gets typed data or a failure, never an unchecked value. Hand it the
 * `options` of the call that runs it, as for a typed method:
 * `readOnce((options) => request({ method: "goal.show", parameters, result: Goal }, options))`.
 * Remove each use when the SDK gains the method.
 */
export type HostRequest = <TResult>(
  operation: HostOperation<TResult>,
  options: LocalNodeRequestOptions,
) => Promise<TResult>;

const requestOf =
  (maia: MaiaClient): HostRequest =>
  ({ method, parameters, result }, { messageId, signal }) => {
    const payload = { method, parameters };
    return maia.request({
      inputSchema: { parse: () => payload },
      messageId,
      outputSchema: { parse: Schema.decodeUnknownSync(result) },
      payload,
      signal,
    });
  };

/** What the screens send requests through: the SDK client, and one request for an operation it has no method for yet. */
export type HostClient = {
  readonly client: LocalNodeClient;
  readonly request: HostRequest;
};

/**
 * The host's SDK clients, over its one transport. `onSkew` runs when the Node
 * refuses this client's protocol version, whichever request it refuses.
 */
export const makeHostClient = (
  transport: MaiaTransport,
  onSkew: () => void,
): HostClient => {
  const watched = watchSkew(transport, onSkew);
  return {
    client: createLocalNodeClient(watched),
    request: requestOf(createMaiaClient(watched)),
  };
};

/**
 * The reads of one host: the records views over its client, and the Project
 * and Session lists.
 */
export const makeHostReads = (client: LocalNodeClient): HostReads => ({
  layer: makeRecordsLayer({ client, instance: instanceOf(client) }),
  projects: firstPage((options) =>
    client.listProjects({ limit: PAGE_SIZE }, options),
  ),
  sessions: (projectId) =>
    firstPage((options) =>
      client.listSessions({ limit: PAGE_SIZE, projectId }, options),
    ),
});
