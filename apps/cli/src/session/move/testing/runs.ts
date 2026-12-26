import assert from "node:assert/strict";

import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import { type CliIo, makeCli } from "../../../index.js";
import { testEnvironment } from "../../../testing/cli.js";

import { projectId, sourceId } from "./records.js";
import type { world } from "./world.js";

/** Runs one invocation; `stdin` serves `--summary-stdin`. */
export const move = async (
  fleet: ReturnType<typeof world>,
  argv: readonly string[],
  stdin?: string,
) => {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    stderr: (text) => stderr.push(text),
    ...(stdin === undefined ? {} : { stdin: () => Effect.succeed(stdin) }),
    stdout: (text) => stdout.push(text),
  };
  const code = await Effect.runPromise(
    makeCli(fleet.resolver)(argv, "0.0.0", io).pipe(
      Effect.provide(testEnvironment([])),
    ),
  );
  return { code, stderr: stderr.join(""), stdout: stdout.join("") };
};

/** Runs one invocation the process dies in: it ends interrupted and has printed no outcome. */
export const killed = async (
  fleet: ReturnType<typeof world>,
  argv: readonly string[],
) => {
  const printed: string[] = [];
  const io: CliIo = {
    stderr: (text) => printed.push(text),
    stdout: (text) => printed.push(text),
  };
  const exit = await Effect.runPromiseExit(
    makeCli(fleet.resolver)(argv, "0.0.0", io).pipe(
      Effect.provide(testEnvironment([])),
    ),
  );
  assert.equal(Exit.hasInterrupts(exit), true);
  assert.doesNotMatch(printed.join(""), /Moved|Created|session\.move/u);
};

/** The labels the new Session carries, which name where it came from. */
export const movedLabels = Object.fromEntries([
  ["moved-from-node", "local"],
  ["moved-from-session", sourceId],
]);

export const MOVE = [
  "session",
  "move",
  sourceId,
  "--to-node",
  "worker",
  "--project",
  projectId,
] as const;

/** The writes a move makes: the target gains a Session (and a note), the source gets archived. */
export const writes = (calls: readonly string[]) =>
  calls.filter((call) =>
    / (?:run|note\.record|session\.create|session\.archive) /u.test(call),
  );

/** A printed `maia …` command as the arguments the CLI receives. */
export const argv = (command: string) =>
  command.replace(/^maia /u, "").split(" ");

type Envelope = {
  readonly error?: { readonly code: string };
  readonly ok: boolean;
  readonly result: {
    readonly command: string;
    readonly result: Record<string, unknown>;
  };
};
export const envelope = (stdout: string) => JSON.parse(stdout) as Envelope;
