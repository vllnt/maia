import { Effect } from "effect";

import { sshRemoteCommand } from "./command/index.js";
import { remotePlatformLayer } from "./command-line.js";
import type { ReleaseDefault } from "./install/index.js";
import { makeRemoteNodeJobs, type RemoteNodeStore } from "./registry/index.js";

/**
 * Remote installs run over the user's ssh; a job a restart cut short ends
 * failed. An install that names no release takes the one `release` names.
 */
export const acquireRemoteNodes = (
  store: RemoteNodeStore,
  release: ReleaseDefault,
) =>
  store.interruptJobs.pipe(
    Effect.ignore,
    Effect.andThen(
      makeRemoteNodeJobs({
        hostLayer: sshRemoteCommand,
        platform: remotePlatformLayer,
        release,
        store,
      }),
    ),
  );
