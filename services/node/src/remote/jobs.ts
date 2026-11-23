import { Effect } from "effect";

import { sshRemoteCommand } from "./command/index.js";
import { remotePlatformLayer } from "./command-line.js";
import { makeRemoteNodeJobs, type RemoteNodeStore } from "./registry/index.js";

/** Remote installs run over the user's ssh; a job a restart cut short ends failed. */
export const acquireRemoteNodes = (store: RemoteNodeStore) =>
  store.interruptJobs.pipe(
    Effect.ignore,
    Effect.andThen(
      makeRemoteNodeJobs({
        hostLayer: sshRemoteCommand,
        platform: remotePlatformLayer,
        store,
      }),
    ),
  );
