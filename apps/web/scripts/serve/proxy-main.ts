#!/usr/bin/env node
import process from "node:process";

import { Effect } from "effect";

import { COLOR_PORTS, FRONT_PORT } from "./colors.ts";
import { EXIT_CONFIG, nodePortOf, stateRoot } from "./config.ts";
import { runProcess } from "./process.ts";
import { HOLD_MS, MAX_HELD, startProxy } from "./proxy.ts";
import { statePath } from "./state.ts";

/**
 * The front proxy as a process (`deploy/maia-web-front.service`): it listens
 * on 127.0.0.1:4380 until a signal stops it. A missing setting ends it with
 * `EX_CONFIG`, which the unit does not restart.
 */
const program = Effect.gen(function* () {
  const nodePort = nodePortOf(process.env);
  const root = stateRoot(process.env);
  if (nodePort === undefined || root === undefined) {
    process.stderr.write(
      "Set MAIA_WEB_NODE_PORT to the Node's loopback port (1024 to 65535) and, if set, MAIA_WEB_STATE to an absolute folder.\n",
    );
    return EXIT_CONFIG;
  }
  yield* Effect.acquireRelease(
    startProxy({
      colorPorts: COLOR_PORTS,
      holdMs: HOLD_MS,
      maxHeld: MAX_HELD,
      nodePort,
      port: FRONT_PORT,
      statePath: statePath(root),
    }),
    (proxy) => proxy.close,
  );
  process.stderr.write(
    `maia-web-front listening on 127.0.0.1:${String(FRONT_PORT)}, /panel/ to 127.0.0.1:${String(nodePort)}\n`,
  );
  return yield* Effect.never;
}).pipe(
  Effect.scoped,
  Effect.catchTag("ProxyError", (error) =>
    Effect.sync(() => {
      process.stderr.write(`${error.message}\n`);
      return 1;
    }),
  ),
);

runProcess(program, 0);
