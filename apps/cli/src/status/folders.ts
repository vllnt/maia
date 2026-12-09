import * as Effect from "effect/Effect";

import { type CommandContext, LOCAL_NODE } from "../command-line/index.js";
import { discoveryOptionsFor } from "../local-node/index.js";

/**
 * Where this machine's Node keeps the profile's files, for a person: JSON
 * and a remote Node carry no paths. `MAIA_HOME` moves none of them;
 * `runtime.root` in `config.toml` keeps them all in one folder.
 */
export const readFolders = (context: CommandContext): Effect.Effect<string> =>
  context.json || (context.node !== undefined && context.node !== LOCAL_NODE)
    ? Effect.succeed("")
    : discoveryOptionsFor(context.profile).pipe(
        Effect.flatMap((options) =>
          Effect.promise(() => import("@maiaos/sdk/node/effect")).pipe(
            Effect.flatMap((sdk) => sdk.localNodeFolders(options)),
          ),
        ),
        Effect.map((folders) =>
          folders === undefined
            ? ""
            : `  runtime folder (this machine): ${folders.runtime}\n  state folder (this machine): ${folders.state}\n`,
        ),
        Effect.orElseSucceed(() => ""),
      );
