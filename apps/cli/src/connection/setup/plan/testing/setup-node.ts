import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect } from "effect";

import { type CliIo, makeCli } from "../../../../index.js";
import {
  type ScriptedAnswer,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../../../../testing/scripted-node.js";

export const folder = mkdtempSync(join(tmpdir(), "maia-setup-file-"));

/** Writes one setup file and returns its path. */
export const fileOf = (name: string, content: unknown): string => {
  const path = join(folder, `${name}.json`);
  writeFileSync(
    path,
    typeof content === "string" ? content : JSON.stringify(content),
  );
  return path;
};

export const nil = JSON.parse("null") as null;
export const at = "2026-10-02T10:00:00.000Z";
export const digest = `sha256:${"b".repeat(64)}`;
export const proof = "p".repeat(43);
export const RESUME = "maia setup --non-interactive --config <path> --yes";

export type Item = Readonly<Record<string, unknown>>;

export const left = (
  executor: string,
  reason: string,
  more: Item = {},
): Item => ({
  auth: "none",
  executor,
  reason,
  ...more,
});
export const codexItem = (
  account: "create" | "existing",
  build = "approve",
): Item => ({
  auth: "vendor-login",
  connection: {
    action: account,
    ...(account === "existing" ? { connectionId: "connection_codex" } : {}),
    maxConcurrentSessions: 4,
    name: "codex",
  },
  executable: { action: build, path: "/opt/bin/codex", version: "0.160.0" },
  executor: "codex-cli",
});
export const previewOf = (claude: Item, codex: Item) => ({
  actorId: "actor_local_user",
  commandId: "command_setup",
  expiresAt: "2026-10-02T10:01:00.000Z",
  inputDigest: digest,
  issuedAt: at,
  items: [claude, codex],
  maxConcurrentSessions: 4,
  method: "connection.system.preview",
  proof,
});
export const signedOut = left("claude-code", "signed-out");
export const toCreate = previewOf(signedOut, codexItem("create"));
export const allDone = previewOf(signedOut, codexItem("existing", "existing"));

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
        maxConcurrentSessions: 4,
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

export type Terminal = {
  readonly answer?: string;
  readonly interactive?: boolean;
  readonly stdin?: string;
};

/** The answer the scripted Node gives a method, or a stale refusal when it has none. */
const answering =
  (answers: Readonly<Record<string, unknown>>) =>
  (payload: unknown): ScriptedAnswer => {
    const { method } = payload as { readonly method: string };
    return method in answers
      ? { ok: true, result: answers[method] }
      : {
          error: {
            code: "storage_conflict",
            message: "Stale.",
            retryable: false,
          },
          ok: false,
        };
  };

/** A terminal outside a Git repository, so the plan has no Project step, that records what the CLI writes and asks. */
const terminalIo = (
  { answer, interactive = false, stdin }: Terminal,
  written: {
    readonly asked: string[];
    readonly errors: string[];
    readonly out: string[];
  },
): CliIo => ({
  cwd: folder,
  interactive,
  prompt: (question) =>
    Effect.sync(() => {
      written.asked.push(question);
      return answer;
    }),
  stderr: (text) => written.errors.push(text),
  ...(stdin === undefined ? {} : { stdin: () => Effect.succeed(stdin) }),
  stdout: (text) => written.out.push(text),
});

/** A CLI on a scripted Node, which refuses a method without an answer as stale. */
export const fixture = (
  answers: Readonly<Record<string, unknown>>,
  terminal: Terminal = {},
) => {
  const out: string[] = [];
  const errors: string[] = [];
  const asked: string[] = [];
  const requests: { readonly method: string }[] = [];
  const io = terminalIo(terminal, { asked, errors, out });
  const transport = scriptedTransport(answering(answers), requests);
  const cli = makeCli(
    scriptedDependencies(scriptedConnector(scriptedConnection(transport))),
  );
  return {
    asked,
    errors,
    methods: () => requests.map(({ method }) => method),
    out,
    requests,
    run: (argv: readonly string[]) => Effect.runPromise(cli(argv, "0.0.0", io)),
  };
};

export type Step = Readonly<Record<string, string>>;
export type Printed = {
  readonly error?: { readonly code: string; readonly message: string };
  readonly ok: boolean;
  readonly result: {
    readonly result: {
      readonly plan?: { digest: string; steps: Step[] };
      readonly preview?: { readonly plan: { readonly steps: readonly Step[] } };
    };
  };
};
export const printed = (text: string): Printed => JSON.parse(text) as Printed;

export const codexOnly = fileOf("codex", {
  executors: ["codex-cli"],
  maxSessions: 4,
  version: 1,
});
export const both = fileOf("both", {
  executors: ["codex-cli", "claude-code"],
  maxSessions: 4,
  version: 1,
});
export const id = ["--command-id", "command_setup"];
export const PREVIEW = "connection.system.preview";
export const CONFIRM = "connection.system.confirm";

/** The `--json --dry-run` output of a setup from `file` on a Node that answers `preview`. */
export const dryRun = async (file: string, preview: unknown = toCreate) => {
  const run = fixture({ [PREVIEW]: preview });
  const code = await run.run([
    "--json",
    "setup",
    "--config",
    file,
    "--dry-run",
    ...id,
  ]);
  return { code, run, text: run.out.join("") };
};
