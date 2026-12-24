import type { ConnectionDetectResult, ConnectionListResult } from "@maiaos/sdk";
import { constVoid } from "effect/Function";

import type { CliDependencies, CliIo } from "../../index.js";
import { makeTestCli } from "../../testing/cli.js";

export const codex = (
  overrides: Partial<ConnectionDetectResult["executors"][number]>,
): ConnectionDetectResult["executors"][number] => ({
  accountKind: "chatgpt",
  auth: "vendor-login",
  binary: {
    found: true,
    onNodePath: true,
    path: "/usr/local/bin/codex",
    version: "0.160.0",
  },
  executableApproved: true,
  executor: "codex-cli",
  ...overrides,
});

export const detected = (
  codexItem: ConnectionDetectResult["executors"][number],
): ConnectionDetectResult => ({
  executors: [
    {
      auth: "unknown",
      binary: { found: false },
      executableApproved: false,
      executor: "claude-code",
    },
    codexItem,
  ],
  method: "connection.detect",
});

export const accounts = (
  items: ConnectionListResult["items"],
): ConnectionListResult => ({ items, method: "connection.list" });

const nil: null = JSON.parse("null");

export type Listed = ConnectionListResult["items"][number];

/** An account in `connection.list`, by default Codex's system-default one. */
export const listed = (overrides: Partial<Listed> = {}): Listed => ({
  configRoot: { kind: "system-default" },
  connectionId: "connection_01",
  createdAt: "2026-01-01T00:00:00.000Z",
  executor: "codex-cli",
  limitedUntil: nil,
  maxConcurrentSessions: 2,
  name: "codex",
  revision: "3",
  schemaVersion: "maia.connection/v1",
  state: "enabled",
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...overrides,
});

/** The list a Node with Codex's system-default account answers. */
export const CODEX_LISTED = accounts([listed()]);

export const run = async (
  dependencies: Partial<CliDependencies>,
  argv: readonly string[] = ["--json", "doctor"],
) => {
  const stdout: string[] = [];
  const io: CliIo = {
    stderr: constVoid,
    stdout: (text) => stdout.push(text),
  };
  const code = await makeTestCli(dependencies as CliDependencies)(
    argv,
    "1.0.0",
    io,
  );
  return { code, stdout: stdout.join("") };
};

export const checksOf = (stdout: string) =>
  (
    JSON.parse(stdout) as {
      readonly result: {
        readonly checks: readonly {
          readonly code: string;
          readonly ok: boolean;
        }[];
      };
    }
  ).result.checks.map((check) => [check.code, check.ok]);

export type Executor = ConnectionDetectResult["executors"][number];

export const ENABLED: NonNullable<Executor["connection"]> = {
  connectionId: "connection_01",
  name: "codex",
  state: "enabled",
};
