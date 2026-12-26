import process from "node:process";

import { runMaiaAgent } from "@maiaos/agent";

/**
 * Stands in for the `maia` CLI while the recorder records the `maia-agent`
 * harness fixtures (H3). It runs `maia agent` as the CLI does, from the built
 * `@maiaos/agent` package, so a recording needs no CLI bundle: the adapter
 * launches it as `<cli> agent --rpc` and it hands Maia's runner the arguments
 * after `agent`. Asked for `--version` alone, it answers as `maia agent
 * --version` does. A replay never runs it: a replay starts no process.
 */
const arguments_ = process.argv.slice(2);
process.exitCode = await runMaiaAgent(
  arguments_[0] === "agent" ? arguments_.slice(1) : arguments_,
);
