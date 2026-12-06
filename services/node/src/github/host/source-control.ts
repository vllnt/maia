import type { SourceControlStatusResult } from "@maiaos/protocol";
import { Clock, DateTime, Effect } from "effect";

import type { GithubHostReader } from "./gh-cli.js";

/**
 * `source-control.status`: each provider the Node reads and where it stands
 * on this Node. GitHub through the host's `gh` is the one provider today; a
 * second is one more adapter's status in this list.
 */
export const readSourceControlStatus = (
  host: Pick<GithubHostReader, "status">,
): Effect.Effect<SourceControlStatusResult> =>
  Effect.gen(function* () {
    const github = yield* host.status;
    const now = yield* Clock.currentTimeMillis;
    return {
      method: "source-control.status",
      observedAt: DateTime.formatIso(DateTime.makeUnsafe(now)),
      providers: [github],
    };
  });
