import process from "node:process";

import * as Effect from "effect/Effect";

import { processIo, runProcessMain } from "../../bootstrap/index.js";
import {
  absentNodeConnector,
  scriptedDependencies,
} from "../../testing/scripted-node.js";
import { showScreen } from "../dashboard.js";
import { loadPiTui } from "../terminal/index.js";
import { terminalLayer } from "../terminal/index.js";

const NO_PROFILE: string | undefined = undefined;

/**
 * The dashboard on this process's real terminal and pi-tui, with a screen
 * whose draw throws: the integration test runs it on a pseudo-terminal to see
 * the terminal restored after a failure inside a pi-tui callback.
 */
runProcessMain(
  showScreen(
    {
      quitKeys: ["q"],
      render: () => {
        throw new Error("The draw failed.");
      },
    },
    {
      dependencies: scriptedDependencies(absentNodeConnector)(NO_PROFILE),
      io: processIo(),
      json: false,
      version: "0.0.0",
    },
  ).pipe(Effect.provide(terminalLayer(process, loadPiTui())), Effect.orDie),
);
