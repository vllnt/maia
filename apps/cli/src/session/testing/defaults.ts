import type { ProtocolError, SessionCreationInput } from "@maiaos/sdk";
import { Effect } from "effect";

import { makeTestCli, unexpected } from "../../testing/cli.js";
import {
  absentNodeConnector,
  exactReference,
  scriptedCall,
  scriptedDependencies,
} from "../../testing/scripted-node.js";

/** A folder inside the registered repository of the fakes below. */
export const REPOSITORY = "/src/app/packages";

/** What the fake Node remembers for the Project: the last-used account, harness and effort. */
export const REMEMBERED = {
  executor: {
    connectionId: "connection_work",
    effort: "high",
    kind: "codex-cli",
  },
  method: "session.defaults.show",
  projectId: "project_app",
} as const;

/** A Node where `REPOSITORY` lies in a registered Project, or in none; it answers each reference by folder or exact ID. */
export const folderCall = (registered: boolean, seen: unknown[] = []) =>
  scriptedCall((payload) => {
    const exact = exactReference(payload);
    if (exact !== undefined) return exact;
    const parameters = JSON.stringify(payload);
    if (parameters.includes('"session.defaults.show"'))
      return { ok: true, result: REMEMBERED };
    return registered && parameters.includes(REPOSITORY)
      ? {
          ok: true,
          result: {
            id: "workspace_app",
            kind: "workspace",
            match: "path",
            method: "reference.resolve",
            outcome: "resolved",
          },
        }
      : {
          error: {
            code: "resource_not_found",
            message:
              "No registered Project contains this folder and no Workspace is selected.",
            retryable: false,
          },
          ok: false,
        };
  }, seen);

const STOP: ProtocolError = {
  code: "resource_not_found",
  message: "Stop here.",
  retryable: false,
};

/** Runs `maia --json <argv>` in `REPOSITORY`; records what the CLI hands the SDK planner, which refuses with `refusal`. */
export const runInRepository = async (
  argv: readonly string[],
  { refusal = STOP, registered = true } = {},
) => {
  const inputs: SessionCreationInput[] = [];
  const seen: unknown[] = [];
  const stderr: string[] = [];
  const stdout: string[] = [];
  const code = await makeTestCli(
    scriptedDependencies(absentNodeConnector, {
      call: folderCall(registered, seen),
      planSessions: (input) => {
        inputs.push(input);
        return Effect.succeed({ error: refusal, ok: false as const });
      },
      runSessions: unexpected,
    }),
  )(["--json", ...argv], "0.0.0", {
    cwd: REPOSITORY,
    stderr: (text) => stderr.push(text),
    stdout: (text) => stdout.push(text),
  });
  return {
    code,
    inputs,
    seen,
    stderr: stderr.join(""),
    stdout: stdout.join(""),
  };
};
