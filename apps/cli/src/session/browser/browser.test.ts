import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import type { CliDependencies } from "../../index.js";
import { makeTestCli } from "../../testing/cli.js";
import {
  exactReference,
  type ScriptedAnswer,
  scriptedCall,
} from "../../testing/scripted-node.js";

const at = "2026-12-04T12:00:00.000Z";
const page = { title: "Example", url: "https://example.com/" };
const receipt = (method: string, commandId: string) => ({
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId,
  createdAt: at,
  eventCursor: "1",
  method,
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: "session_01", type: "browser" },
  updatedAt: at,
});
const png = Buffer.from("89504e470d0a1a0a", "hex");

const answering = (answer: ScriptedAnswer) => {
  const requests: unknown[] = [];
  const stderr: string[] = [];
  const stdout: string[] = [];
  const call = scriptedCall((payload) => {
    const exact = exactReference(payload);
    if (exact !== undefined) return exact;
    requests.push(payload);
    return answer;
  });
  return {
    requests,
    run: (argv: readonly string[]) =>
      makeTestCli({ call } as CliDependencies)(argv, "0.0.0", {
        stderr: (text) => {
          stderr.push(text);
        },
        stdout: (text) => {
          stdout.push(text);
        },
      }),
    stderr,
    stdout,
  };
};

void test("session browser act sends each action's own input by ref", async () => {
  const output = answering({
    ok: true,
    result: {
      action: "select",
      commandId: "act-1",
      delivery: "new",
      method: "browser.act",
      page,
      receipt: receipt("browser.act", "act-1"),
      ref: "e7",
      sessionId: "session_01",
    },
  });
  const code = await output.run([
    "--json",
    "session",
    "browser",
    "act",
    "session_01",
    "select",
    "e7",
    "--value",
    "red",
    "--value",
    "blue",
    "--command-id",
    "act-1",
  ]);
  assert.equal(code, 0);
  assert.deepEqual(output.requests, [
    {
      method: "browser.act",
      parameters: {
        action: "select",
        commandId: "act-1",
        ref: "e7",
        sessionId: "session_01",
        values: ["red", "blue"],
      },
    },
  ]);
  const refused = answering({ ok: true, result: {} });
  assert.equal(
    await refused.run([
      "--json",
      "session",
      "browser",
      "act",
      "session_01",
      "hover",
      "e7",
    ]),
    64,
  );
  assert.deepEqual(refused.requests, []);
});

void test("session browser screenshot writes the PNG to --out, readable by its owner alone", async () => {
  const root = mkdtempSync(join(tmpdir(), "maia-cli-browser-"));
  try {
    const out = join(root, "page.png");
    const output = answering({
      ok: true,
      result: {
        commandId: "shot-1",
        delivery: "new",
        image: {
          artifactId: "artifact_01",
          bytes: png.byteLength,
          data: png.toString("base64"),
          mediaType: "image/png",
          sha256: "a".repeat(64),
        },
        method: "browser.screenshot",
        page,
        receipt: receipt("browser.screenshot", "shot-1"),
        sessionId: "session_01",
      },
    });
    const code = await output.run([
      "session",
      "browser",
      "screenshot",
      "session_01",
      "--out",
      out,
      "--command-id",
      "shot-1",
    ]);
    assert.equal(code, 0);
    assert.deepEqual(readFileSync(out), png);
    assert.equal(statSync(out).mode & 0o777, 0o600);
    assert.match(output.stdout.join(""), /artifact_01/u);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
