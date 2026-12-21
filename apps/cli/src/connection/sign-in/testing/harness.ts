import assert from "node:assert/strict";

import type { Connection } from "@maiaos/sdk";

import { replayStdin } from "../../../command-line/input/index.js";
import type { CliDependencies, CliIo } from "../../../index.js";
import { makeTestCli } from "../../../testing/cli.js";
import {
  type ScriptedAnswer,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../../../testing/scripted-node.js";

const nil = JSON.parse("null") as null;
export const at = "2026-12-06T10:00:00.000Z";
export const AUTH_URL = "https://auth.example.com/oauth/authorize?code=true";
/** A fake one-time code: the vendor's part, a `#`, then its state. */
export const CODE = "fake-code-Zq81#fake-state-Lm42";
const CODE_PARTS = ["fake-code-Zq81", "fake-state-Lm42"];

const account = (revision: string): Connection => ({
  configRoot: { kind: "maia-managed", path: "/private/maia/accounts/c1" },
  connectionId: "connection_c1",
  createdAt: at,
  executor: "claude-code",
  limitedUntil: nil,
  maxConcurrentSessions: 2,
  name: "claude-1",
  revision,
  schemaVersion: "maia.connection/v1",
  state: "enabled",
  updatedAt: at,
});

type Request = {
  readonly method: string;
  readonly parameters: Readonly<Record<string, string>>;
};

/** A write's answer one revision past the one it expected, with its receipt. */
const revised = ({ method, parameters }: Request) => {
  const connection = account(
    String(BigInt(parameters.expectedRevision ?? "0") + 1n),
  );
  return {
    commandId: parameters.commandId,
    connection,
    delivery: "new",
    expectedRevision: parameters.expectedRevision,
    method,
    receipt: {
      actorId: "actor_local_user",
      aggregateRevision: connection.revision,
      commandId: parameters.commandId,
      createdAt: at,
      eventCursor: "1",
      method,
      receiptId: "receipt_01",
      schemaVersion: 1,
      state: "succeeded",
      target: { id: connection.connectionId, type: "connection" },
      updatedAt: at,
    },
  };
};

type Refusal = { readonly code: string; readonly message: string };

type Options = {
  readonly dependencies?: Partial<CliDependencies>;
  readonly executor?: string;
  readonly io?: Partial<CliIo>;
};

/** The Node's answer to one request: the account, a started sign-in, or the next refusal of a completion. */
const answerOf = (
  request: Request,
  refusals: Refusal[],
  executor = "claude-code",
): ScriptedAnswer => {
  if (request.method === "connection.show")
    return {
      ok: true,
      result: {
        connection: { ...account("1"), executor },
        method: "connection.show",
      },
    };
  if (request.method === "connection.login.start")
    return {
      ok: true,
      result: {
        ...revised(request),
        login: { authUrl: AUTH_URL, expiresAt: at, loginId: "login_claude" },
      },
    };
  const refusal = refusals.shift();
  return refusal === undefined
    ? { ok: true, result: revised(request) }
    : { error: { ...refusal, retryable: false }, ok: false };
};

/** A terminal that records what the CLI writes and replays `stdin`. */
const ioOf = (
  stdin: string,
  written: { readonly stderr: string[]; readonly stdout: string[] },
  io?: Partial<CliIo>,
): CliIo => ({
  stderr: (text) => written.stderr.push(text),
  // The CLI's own replay, so the read keeps its byte and chunk limits.
  stdin: replayStdin(stdin),
  stdout: (text) => written.stdout.push(text),
  ...io,
});

/** A Node with one account at revision 1, Claude Code unless named; `refusals` answers the next completions. */
export const harness = (
  stdin: string,
  refusals: Refusal[] = [],
  options: Options = {},
) => {
  const requests: Request[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const transport = scriptedTransport((payload) => {
    const request = payload as Request;
    requests.push(request);
    return answerOf(request, refusals, options.executor);
  });
  const io = ioOf(stdin, { stderr, stdout }, options.io);
  const cli = makeTestCli(
    scriptedDependencies(
      scriptedConnector(scriptedConnection(transport)),
      options.dependencies,
    ),
  );
  return {
    output: () => `${stdout.join("")}\n${stderr.join("")}`,
    requests,
    run: (argv: readonly string[]) => cli(argv, "0.0.0", io),
    stderr,
    stdout,
  };
};

export const COMPLETE = [
  "connection",
  "login",
  "complete",
  "connection_c1",
  "--login",
  "login_claude",
  "--expected-revision",
  "2",
];

export const expectNoCode = (text: string) => {
  CODE_PARTS.forEach((part) => {
    assert.equal(text.includes(part), false, `the output holds ${part}`);
  });
};
