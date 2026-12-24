import { Effect } from "effect";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import type { SessionWorktreeRecord } from "../../storage/index.js";
import {
  requireRecord,
  type SessionWorktreeServiceInput,
} from "../context/index.js";

import { projectScriptInput } from "./run.js";
import { readProjectCommands, readProjectScripts } from "./scripts.js";

const refused = (message: string) =>
  Effect.fail(makeNodeRuntimeError("configuration_invalid", message));

const NO_DEV =
  "The Session's Project names no dev command: add a 'dev' command beside 'setup' in .maia/worktree.json, have a person confirm it with session.setup.preview and session.setup.confirm, then start a new Session.";

const NOT_SET_UP =
  "The Session's setup has not run under a person's confirmation: confirm it with session.setup.preview and session.setup.confirm, then start the Session.";

const CHANGED =
  "The Project's dev command, or a script its setup, teardown or dev command names, changed since this Session's setup ran under a person's confirmation: start a new Session.";

/** The variables a preview server listens by. */
const HOST_VARIABLE = "HOST";

const PORT_VARIABLE = "PORT";

/**
 * The Project's dev command, while every script the Session's setup ran
 * under still matches the digest it recorded. A new or changed script
 * refuses with the next step.
 */
const confirmedDevelopmentCommand = Effect.fn(
  "SessionWorktree.confirmedDevCommand",
)(function* (
  input: SessionWorktreeServiceInput,
  record: SessionWorktreeRecord,
) {
  const commands = yield* readProjectCommands(input, record);
  if (commands.dev === undefined) return yield* refused(NO_DEV);
  const ran = yield* input.database.sessionWorktrees.readSetupRunDigest(
    record.sessionId,
  );
  if (record.setup !== "succeeded" || ran === undefined)
    return yield* refused(NOT_SET_UP);
  const { script } = yield* readProjectScripts(input, record, commands);
  if (script.digest !== ran) return yield* refused(CHANGED);
  return commands.dev;
});

/**
 * Starts the Session's preview server in its worktree, in the caller's
 * scope: the Project's confirmed dev command, run in the contained runner
 * with `PORT` and `HOST=127.0.0.1`.
 */
export const startSessionPreviewServer = Effect.fn(
  "SessionWorktree.startPreviewServer",
)(function* (
  input: SessionWorktreeServiceInput,
  sessionId: string,
  port: number,
) {
  const record = yield* requireRecord(input, sessionId);
  if (record.state !== "active")
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "storage_conflict",
        "The coding Session has its archive already.",
      ),
    );
  const command = yield* confirmedDevelopmentCommand(input, record);
  if (input.serve === undefined)
    return yield* refused("This Node runs no dev server.");
  const run = yield* projectScriptInput(input, record, {
    command,
    environment: {
      [HOST_VARIABLE]: "127.0.0.1",
      [PORT_VARIABLE]: String(port),
    },
    onSpawn: Effect.void,
    role: "dev",
  });
  return yield* input.serve(run);
});
