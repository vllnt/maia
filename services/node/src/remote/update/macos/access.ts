import { openNodeBridge } from "@maiaos/sdk/node/effect";
import { Context, DateTime, Effect, Option, Schema } from "effect";

import { listAggregateEvents } from "../../../events/index.js";
import { ProfilePaths } from "../../../runtime/index.js";
import { readDatabaseFile } from "../../../storage/database/index.js";
import { getAggregateRevision } from "../../../storage/journal/index.js";
import { RemoteCommand } from "../../command/index.js";
import { scriptNonce } from "../../host/index.js";
import {
  DEFAULT_DRAIN,
  drainToIdle,
  reconnecting,
} from "../../install/index.js";

import {
  failure,
  JOURNAL_EVENTS,
  type MacNode,
  type MacNodeAccess,
  NODE_SUBJECT,
  scriptOf,
} from "./release.js";

/** The bridge of the profile's Node, opened through the home's launcher for each call. */
const openBridge =
  (command: RemoteCommand["Service"], node: MacNode, temporary: string) =>
  <TValue>(
    use: (
      bridge: Effect.Success<ReturnType<typeof openNodeBridge>>,
    ) => Effect.Effect<TValue, unknown>,
  ) =>
    Effect.scoped(
      command
        .spawn(scriptOf(node, temporary, ["bridge", "--profile", node.profile]))
        .pipe(Effect.flatMap(openNodeBridge), Effect.flatMap(use)),
    );

const bridgeFailure = (error: unknown) =>
  failure(
    "step_failed",
    `The Node's bridge did not answer: ${error instanceof Error ? error.message : "unknown failure"}`,
  );

const decodeStarted = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ previousShutdown: Schema.String })),
);

/** When the Node came up after an unclean end, in epoch milliseconds, from the newest events of the journal at `path`. */
export const uncleanStartsIn = (path: string) =>
  readDatabaseFile(path, (database) => {
    const revision = getAggregateRevision(database, NODE_SUBJECT);
    if (revision === undefined) return [];
    const after = BigInt(revision) - BigInt(JOURNAL_EVENTS);
    return listAggregateEvents(database, {
      ...NODE_SUBJECT,
      afterAggregateSequence: String(after > 0n ? after : 0n),
      limit: JOURNAL_EVENTS,
    });
  }).pipe(
    Effect.map((events) =>
      events.flatMap(({ eventType, payloadJson, recordedAt }) =>
        eventType === "node.started" &&
        Option.getOrUndefined(decodeStarted(payloadJson))?.previousShutdown ===
          "unclean"
          ? Option.toArray(
              Option.map(DateTime.make(recordedAt), DateTime.toEpochMillis),
            )
          : [],
      ),
    ),
  );

const liveUncleanStarts = (profile: string) =>
  Effect.gen(function* () {
    const paths = yield* ProfilePaths;
    const database = yield* paths.locateDatabase({ profile });
    return yield* uncleanStartsIn(database);
  }).pipe(
    Effect.provide(ProfilePaths.layer),
    Effect.mapError(() =>
      failure(
        "step_failed",
        `The journal of profile ${profile} could not be read for crashes.`,
      ),
    ),
  );

const liveAccess: MacNodeAccess = {
  drain: (node, temporary, options) =>
    Effect.gen(function* () {
      const open = openBridge(yield* RemoteCommand, node, temporary);
      yield* drainToIdle(
        reconnecting((use) => open((bridge) => use(bridge.client))),
        yield* scriptNonce,
        { ...DEFAULT_DRAIN, ...options },
      );
    }),
  hello: (node, temporary) =>
    Effect.flatMap(RemoteCommand, (command) =>
      openBridge(
        command,
        node,
        temporary,
      )((bridge) => Effect.succeed(bridge.hello)),
    ).pipe(Effect.mapError(bridgeFailure)),
  uncleanStarts: liveUncleanStarts,
};

/** How the updater reaches a macOS Node; the live bridge and journal unless a test replaces them. */
export class MacNodeAccessReference extends Context.Reference<MacNodeAccess>(
  "@maiaos/node/remote/update/MacNodeAccess",
  { defaultValue: () => liveAccess },
) {}
