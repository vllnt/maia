import assert from "node:assert/strict";
import test from "node:test";

import * as Effect from "effect/Effect";

import { makeTestCli } from "../../testing/cli.js";
import {
  NO_REMOTE_NODES,
  type ScriptedAnswer,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../../testing/scripted-node.js";

const at = "2026-12-12T12:00:00.000Z";
const binding = {
  expectedRevision: "4",
  inputDigest: "d".repeat(64),
  proof: "p".repeat(43),
  validUntil: "2026-12-12T12:00:30.000Z",
} as const;

const field = (value: unknown, name: string): unknown =>
  Reflect.get(new Object(value), name);

/** How a scripted Node answers: each preview as asked or changed, or with an error, and each confirmation's command and Session. */
type Script = {
  readonly confirmCommandId?: string;
  readonly confirmSessionId?: string;
  readonly preview?: (parameters: unknown) => object;
  readonly previewError?: string;
};

/** A Node that echoes each preview and, by default, answers each confirmation with a receipt of another command, which the SDK cannot verify. */
const scriptedNode = (requests: unknown[], script: Script = {}) =>
  scriptedTransport((payload): ScriptedAnswer => {
    const method = String(field(payload, "method"));
    const parameters = field(payload, "parameters");
    if (method.endsWith(".preview") && script.previewError !== undefined)
      return {
        error: {
          code: script.previewError,
          message: "The preview's outcome is unknown.",
          retryable: false,
        },
        ok: false,
      };
    if (method.endsWith(".preview"))
      return {
        ok: true,
        result: {
          ...binding,
          commandId: field(parameters, "commandId"),
          method,
          ...(field(parameters, "mode") === undefined
            ? {}
            : { mode: field(parameters, "mode") }),
          path: "context-handoff",
          ...(field(parameters, "rerun") === undefined
            ? {}
            : { rerun: field(parameters, "rerun") }),
          sessionId: field(parameters, "sessionId"),
          ...(method === "session.fork.preview"
            ? { turnId: "turn_01" }
            : { target: field(parameters, "target") }),
          ...script.preview?.(parameters),
        },
      };
    const sessionId = script.confirmSessionId ?? "session_new";
    return {
      ok: true,
      result: {
        delivery: "new",
        method,
        path: "context-handoff",
        receipt: {
          actorId: "actor_local_user",
          aggregateRevision: "1",
          commandId: script.confirmCommandId ?? "command_other",
          createdAt: at,
          eventCursor: "9",
          method: "session.create",
          receiptId: "receipt_other",
          schemaVersion: 1,
          state: "succeeded",
          target: { id: sessionId, type: "session" },
          updatedAt: at,
        },
        session: {
          createdAt: at,
          id: sessionId,
          projectId: "project_1",
          revision: "1",
          schemaVersion: 4,
          state: "idle",
          updatedAt: at,
          workspaceId: "workspace_1",
          workspaceRevision: "1",
        },
        sourceSessionId: field(parameters, "sessionId"),
      },
    };
  }, requests);

/** One run of the CLI's own dependencies, with nothing in place of its Session client. */
const run = async (
  argv: readonly string[],
  requests: unknown[],
  {
    input = "",
    script = {},
  }: { readonly input?: string; readonly script?: Script } = {},
) => {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await makeTestCli(
    scriptedDependencies(
      scriptedConnector(scriptedConnection(scriptedNode(requests, script))),
      NO_REMOTE_NODES,
    ),
  )(argv, "0.0.0", {
    stderr: (chunk) => stderr.push(chunk),
    stdin: () => Effect.succeed(input),
    stdout: (chunk) => stdout.push(chunk),
  });
  return { code, stderr: stderr.join(""), stdout: stdout.join("") };
};

/** Each command, the command ID it sends, the target a switch names and the flag that makes a successor (a switch is in place by default). */
const CASES: readonly {
  readonly command: "fork" | "switch";
  readonly commandId: string;
  readonly successor: readonly string[];
  readonly target: readonly string[];
}[] = [
  { command: "fork", commandId: "fork_1", successor: [], target: [] },
  {
    command: "switch",
    commandId: "switch_1",
    successor: ["--new-session"],
    target: ["--connection", "connection_02"],
  },
];

CASES.forEach(({ command, commandId, target }) => {
  void test(`session ${command} previews and confirms through the CLI's Session client, and an unverified confirmation names its command ID to reconcile`, async () => {
    const requests: unknown[] = [];
    const previewed = await run(
      [
        "--json",
        "session",
        command,
        "session_src",
        ...target,
        "--command-id",
        commandId,
        "--dry-run",
      ],
      requests,
    );
    assert.equal(previewed.code, 0, previewed.stderr);
    const confirmed = await run(
      ["--json", "session", command, "--confirm-stdin"],
      requests,
      { input: previewed.stdout },
    );
    assert.equal(confirmed.code, 76, confirmed.stderr);
    const refused: unknown = JSON.parse(confirmed.stderr);
    assert.equal(field(field(refused, "error"), "code"), "outcome_unknown");
    assert.deepEqual(field(refused, "recovery"), { commandId });
    assert.deepEqual(
      requests.map((payload) => field(payload, "method")),
      [`session.${command}.preview`, `session.${command}.confirm`],
    );
  });
});

const methods = (requests: readonly unknown[]) =>
  requests.map((payload) => field(payload, "method"));

/** The error and recovery a refused run reports on stderr. */
const refusal = (stderr: string) => {
  const refused: unknown = JSON.parse(stderr);
  return {
    code: field(field(refused, "error"), "code"),
    recovery: field(refused, "recovery"),
  };
};

CASES.forEach(({ command, commandId, successor, target }) => {
  void test(`session ${command} --dry-run names its command ID to reconcile when the preview's outcome is unknown`, async () => {
    const requests: unknown[] = [];
    const previewed = await run(
      [
        "--json",
        "session",
        command,
        "session_src",
        ...target,
        "--command-id",
        commandId,
        "--dry-run",
      ],
      requests,
      { script: { previewError: "outcome_unknown" } },
    );
    assert.equal(previewed.code, 76, previewed.stderr);
    assert.deepEqual(refusal(previewed.stderr), {
      code: "outcome_unknown",
      recovery: { commandId },
    });
    assert.deepEqual(methods(requests), [`session.${command}.preview`]);
  });

  void test(`session ${command} --yes never starts a successor that is its own source`, async () => {
    const requests: unknown[] = [];
    const confirmed = await run(
      [
        "--json",
        "session",
        command,
        "session_src",
        ...target,
        ...successor,
        "--command-id",
        commandId,
        "--yes",
      ],
      requests,
      {
        script: {
          confirmCommandId: commandId,
          confirmSessionId: "session_src",
        },
      },
    );
    assert.equal(confirmed.code, 76, confirmed.stderr);
    assert.deepEqual(refusal(confirmed.stderr), {
      code: "outcome_unknown",
      recovery: { commandId },
    });
    assert.deepEqual(methods(requests), [
      `session.${command}.preview`,
      `session.${command}.confirm`,
    ]);
  });
});

/** Each preview that changes the request, and the command line that sent it. */
const CHANGED: readonly {
  readonly argv: readonly string[];
  readonly command: "fork" | "switch";
  readonly name: string;
  readonly preview: () => object;
}[] = [
  {
    argv: ["--turn", "turn_01", "--rerun", "--text", "first"],
    command: "fork",
    name: "edits the rerun's text",
    preview: () => ({ rerun: { text: "second" } }),
  },
  {
    argv: ["--turn", "turn_01"],
    command: "fork",
    name: "adds a rerun",
    preview: () => ({ rerun: {} }),
  },
  {
    argv: ["--connection", "connection_02"],
    command: "switch",
    name: "replaces the connection",
    preview: () => ({ target: { connectionId: "connection_other" } }),
  },
];

CHANGED.forEach(({ argv, command, name, preview }) => {
  void test(`session ${command} --yes never confirms a preview that ${name}`, async () => {
    const requests: unknown[] = [];
    const result = await run(
      [
        "--json",
        "session",
        command,
        "session_src",
        ...argv,
        "--command-id",
        "changed_1",
        "--yes",
      ],
      requests,
      { script: { preview } },
    );
    assert.equal(result.code, 70, result.stderr);
    assert.deepEqual(field(JSON.parse(result.stderr), "error"), {
      code: "invalid_response",
      message: "The Node's answer did not match the request.",
      retryable: false,
    });
    assert.deepEqual(methods(requests), [`session.${command}.preview`]);
  });
});
