import assert from "node:assert/strict";
import test from "node:test";

import { makeTestCli } from "../testing/cli.js";
import {
  absentNodeConnector,
  exactReference,
  NO_REMOTE_NODES,
  type ScriptedAnswer,
  scriptedCall,
  scriptedDependencies,
} from "../testing/scripted-node.js";

const field = (value: unknown, name: string): unknown =>
  Reflect.get(new Object(value), name);

const READY = {
  method: "source-control.status",
  observedAt: "2026-12-05T13:00:00.000Z",
  providers: [
    {
      accounts: [
        {
          active: true,
          host: "github.com",
          login: "example-user",
          scopes: ["repo", "workflow"],
        },
      ],
      id: "github",
      label: "GitHub",
      state: "ready",
      support: "supported",
      tool: { command: "gh", version: "2.102.0" },
    },
  ],
} as const;

const SIGNED_OUT = {
  ...READY,
  providers: [
    {
      accounts: [],
      command: "gh auth login",
      id: "github",
      label: "GitHub",
      reason:
        "The gh CLI on this Node has no sign-in to github.com. Sign in as the user the Node runs as.",
      state: "signed_out",
      support: "supported",
      tool: { command: "gh", version: "2.102.0" },
    },
  ],
} as const;

const run = async (argv: readonly string[], answer?: ScriptedAnswer) => {
  const seen: (readonly [string, unknown])[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await makeTestCli(
    scriptedDependencies(absentNodeConnector, {
      ...NO_REMOTE_NODES,
      call: scriptedCall((payload) => {
        const exact = exactReference(payload);
        if (exact !== undefined) return exact;
        seen.push([
          String(field(payload, "method")),
          field(payload, "parameters"),
        ]);
        return answer ?? { ok: true, result: READY };
      }),
    }),
  )(argv, "0.0.0", {
    stderr: (text) => stderr.push(text),
    stdout: (text) => stdout.push(text),
  });
  return { code, seen, stderr: stderr.join(""), stdout: stdout.join("") };
};

void test("source-control status asks the Node once and prints its answer as JSON", async () => {
  const shown = await run(["--json", "source-control", "status"]);
  assert.equal(shown.code, 0, shown.stderr);
  assert.deepEqual(shown.seen, [["source-control.status", {}]]);
  assert.deepEqual(JSON.parse(shown.stdout), {
    ok: true,
    result: { command: "source-control.status", result: READY },
  });
});

void test("source-control status prints each provider, its CLI and each account", async () => {
  const shown = await run(["source-control", "status"]);
  assert.equal(shown.code, 0, shown.stderr);
  assert.deepEqual(shown.stdout.split("\n"), [
    "GitHub\tready\tgh 2.102.0",
    "  example-user@github.com (active)\trepo,workflow",
    "",
  ]);
});

void test("source-control status names a signed-out provider with the command that fixes it", async () => {
  const shown = await run(["source-control", "status"], {
    ok: true,
    result: SIGNED_OUT,
  });
  assert.equal(shown.code, 0, shown.stderr);
  assert.deepEqual(shown.stdout.split("\n"), [
    "GitHub\tsigned_out\tgh 2.102.0",
    "  The gh CLI on this Node has no sign-in to github.com. Sign in as the user the Node runs as.",
    "  Fix: gh auth login",
    "",
  ]);
});

void test("source-control status takes no argument", async () => {
  const refused = await run(["source-control", "status", "github"]);
  assert.notEqual(refused.code, 0);
  assert.deepEqual(refused.seen, []);
});
