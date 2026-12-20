import { tmpdir } from "node:os";

import { Effect } from "effect";

import { type CliIo, makeCli } from "../../index.js";
import { testEnvironment } from "../../testing/cli.js";
import {
  type ScriptedAnswer,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../../testing/scripted-node.js";

export const gatewayHint =
  "maia login gateway --name <name> --base-url https://proxy.example.test --api-key-stdin";

export const nil = JSON.parse("null") as null;
export const at = "2026-10-02T10:00:00.000Z";
export const digest = `sha256:${"b".repeat(64)}`;
export const proof = "p".repeat(43);

export const detected = {
  executors: [
    {
      accountKind: "api_key_helper",
      auth: "custom-endpoint",
      binary: {
        found: true,
        onNodePath: true,
        path: "/Users/example/.local/bin/claude",
        version: "2.1.287",
      },
      endpoint: {
        credential: "helper",
        hint: gatewayHint,
        host: "proxy.example.test",
      },
      executableApproved: false,
      executor: "claude-code",
    },
    {
      accountKind: "chatgpt",
      auth: "vendor-login",
      binary: {
        found: true,
        onNodePath: true,
        path: "/Users/example/.local/bin/codex",
        version: "0.160.0",
      },
      executableApproved: false,
      executor: "codex-cli",
    },
  ],
  method: "connection.detect",
} as const;

export const previewOf = (codex: Record<string, unknown>) => ({
  actorId: "actor_local_user",
  commandId: "command_setup",
  expiresAt: "2026-10-02T10:01:00.000Z",
  inputDigest: digest,
  issuedAt: at,
  items: [
    {
      auth: "custom-endpoint",
      endpoint: {
        credential: "helper",
        hint: gatewayHint,
        host: "proxy.example.test",
      },
      executor: "claude-code",
      reason: "settings-endpoint",
    },
    { auth: "vendor-login", executor: "codex-cli", ...codex },
  ],
  method: "connection.system.preview",
  proof,
});
export const codexExecutable = {
  action: "approve",
  path: "/Users/example/.local/bin/codex",
  version: "0.160.0",
} as const;
export const toCreate = previewOf({
  connection: { action: "create", maxConcurrentSessions: 6, name: "codex" },
  executable: codexExecutable,
});
/** The Node repeats the requested cap in its preview; the confirmation sends it back. */
export const toCreateCapped = { ...toCreate, maxConcurrentSessions: 6 };
export const receipt = (
  method: string,
  target: { id: string; type: string },
) => ({
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId: "setup_0123",
  createdAt: at,
  eventCursor: "4",
  method,
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target,
  updatedAt: at,
});
export const confirmed = {
  actorId: "actor_local_user",
  commandId: "command_setup",
  delivery: "new",
  inputDigest: digest,
  items: [
    {
      approvalReceipt: receipt("integration.apply.codex", {
        id: "codex",
        type: "integration-authorization",
      }),
      connection: {
        configRoot: { kind: "system-default" },
        connectionId: "connection_codex",
        createdAt: at,
        executor: "codex-cli",
        limitedUntil: nil,
        maxConcurrentSessions: 6,
        name: "codex",
        revision: "1",
        schemaVersion: "maia.connection/v1",
        state: "enabled",
        updatedAt: at,
      },
      connectionReceipt: receipt("connection.create", {
        id: "connection_codex",
        type: "connection",
      }),
      executor: "codex-cli",
    },
  ],
  method: "connection.system.confirm",
};

export type Answers = Readonly<Record<string, unknown>>;

type Terminal = {
  readonly answer?: string;
  readonly interactive?: boolean;
  readonly stdin?: string;
  readonly stdoutIsTerminal?: boolean;
};

/** A terminal outside a Git repository, so the plan has no Project step, that records what the CLI writes and asks. */
const terminalIo = (
  { answer, interactive = false, stdin, stdoutIsTerminal }: Terminal,
  written: {
    readonly asked: string[];
    readonly error: string[];
    readonly out: string[];
  },
): CliIo => ({
  cwd: tmpdir(),
  interactive,
  prompt: (question) =>
    Effect.sync(() => {
      written.asked.push(question);
      return answer;
    }),
  stderr: (text) => {
    written.error.push(text);
  },
  ...(stdin === undefined ? {} : { stdin: () => Effect.succeed(stdin) }),
  stdout: (text) => {
    written.out.push(text);
  },
  ...(stdoutIsTerminal === undefined ? {} : { stdoutIsTerminal }),
});

/** The answer the scripted Node gives a method, or a stale refusal when it has none. */
const answering =
  (answers: Answers) =>
  (payload: unknown): ScriptedAnswer => {
    const method = (payload as { readonly method: string }).method;
    const answered: Answers = {
      // Every account `connection detect` reads its status against.
      ["connection.list"]: { items: [], method: "connection.list" },
      ...answers,
    };
    return method in answered
      ? { ok: true, result: answered[method] }
      : {
          error: {
            code: "storage_conflict",
            message: "Stale.",
            retryable: false,
          },
          ok: false,
        };
  };

export const fixture = (answers: Answers, terminal: Terminal = {}) => {
  const out: string[] = [];
  const error: string[] = [];
  const asked: string[] = [];
  const requests: unknown[] = [];
  const io = terminalIo(terminal, { asked, error, out });
  const transport = scriptedTransport(answering(answers), requests);
  const cli = makeCli(
    scriptedDependencies(scriptedConnector(scriptedConnection(transport))),
  );
  return {
    asked,
    errors: error,
    out,
    requests,
    run: (argv: readonly string[]) => Effect.runPromise(cli(argv, "0.0.0", io)),
    /** Runs with these variables and nothing ambient, such as `NO_COLOR`. */
    runWith: (
      argv: readonly string[],
      variables: readonly (readonly [string, string])[],
    ) =>
      Effect.runPromise(
        cli(argv, "0.0.0", io).pipe(Effect.provide(testEnvironment(variables))),
      ),
  };
};

export const piPath = "/usr/local/bin/pi";

export const existingCapped = (
  cap: number,
  executable: Record<string, unknown>,
) =>
  previewOf({
    connection: {
      action: "existing",
      connectionId: "connection_codex",
      maxConcurrentSessions: cap,
      name: "codex",
    },
    executable,
  });
export const approved = {
  action: "existing",
  path: "/Users/example/.local/bin/codex",
};

export const installPlan = {
  command:
    "npm install --global --prefix /Users/example/.local --registry https://registry.npmjs.org --no-audit --no-fund @openai/codex@0.160.0",
  package: "@openai/codex",
  prefix: "/Users/example/.local",
  publishedAt: "2026-09-20T10:00:00.000Z",
  version: "0.160.0",
};

export const installed = {
  actorId: "actor_local_user",
  approval: receipt("integration.apply.codex", {
    id: "codex",
    type: "integration-authorization",
  }),
  commandId: "command_install",
  delivery: "new",
  executor: "codex-cli",
  inputDigest: digest,
  installed: { binary: "/Users/example/.local/bin/codex", version: "0.160.0" },
  method: "harness.install.confirm",
  receipt: receipt("harness.install.confirm", {
    id: "codex-cli",
    type: "harness",
  }),
};
