import { Effect } from "effect";
import { expect } from "vitest";

import type { RunDesktopNodeOptions } from "../../application/index.js";
import { runNodeCli } from "../node-cli.js";
import type { NodeCliIo } from "../output/index.js";

/** The version every `maia-node` run of these tests reports. */
export const VERSION = "0.0.0";

export const createHarness = (commit?: string) => {
  const stderr: string[] = [];
  const stdout: string[] = [];
  const starts: RunDesktopNodeOptions[] = [];
  const io: NodeCliIo = {
    stderr: (text) => {
      stderr.push(text);
    },
    stdout: (text) => {
      stdout.push(text);
    },
  };
  const execute = (arguments_: readonly string[]) =>
    Effect.runSync(
      runNodeCli(arguments_, {
        dependencies: {
          startDesktop: (options) =>
            Effect.sync(() => {
              starts.push(options);
            }),
        },
        ...(commit === undefined ? {} : { commit }),
        io,
        version: VERSION,
      }),
    );

  return { execute, io, starts, stderr, stdout };
};

export const expectInvalidWithoutStartup = (arguments_: readonly string[]) => {
  const harness = createHarness();

  expect(harness.execute(arguments_)).toBe(64);
  expect(harness.starts).toEqual([]);
  expect(harness.stdout).toEqual([]);
  expect(JSON.parse(harness.stderr.join(""))).toMatchObject({
    error: { code: "invalid_argument" },
    ok: false,
  });
};
