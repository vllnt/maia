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

const openedWith = (driver: string) =>
  answering({
    ok: true,
    result: {
      browser: {
        driver,
        network: "public",
        openedAt: at,
        sessionId: "session_01",
      },
      commandId: "open-1",
      delivery: "new",
      method: "browser.open",
      receipt: receipt("browser.open", "open-1"),
      sessionId: "session_01",
    },
  });

void test("session browser open says which driver drives the page, and how to get the external one", async () => {
  const argv = [
    "session",
    "browser",
    "open",
    "session_01",
    "--command-id",
    "open-1",
  ];
  const external = openedWith("external");
  assert.equal(await external.run(argv), 0);
  assert.match(
    external.stdout.join(""),
    /Driver:\s+external automation CLI\n/u,
  );
  const fallback = openedWith("built_in");
  assert.equal(await fallback.run(argv), 0);
  assert.match(
    fallback.stdout.join(""),
    /Driver:\s+built-in \(fallback: the Node found no agent-browser 0\.45\.0 on its PATH\)\n/u,
  );
});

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

const capture = (artifactId: string, digit: string) => ({
  artifactId,
  bytes: png.byteLength,
  sha256: digit.repeat(64),
});

void test("session browser screenshot --before records a before and after pair", async () => {
  const output = answering({
    ok: true,
    result: {
      commandId: "shot-2",
      delivery: "new",
      image: {
        ...capture("artifact_02", "b"),
        mediaType: "image/png",
      },
      method: "browser.screenshot",
      page,
      pair: {
        after: capture("artifact_02", "b"),
        before: capture("artifact_01", "a"),
        url: page.url,
        viewport: { height: 800, width: 1280 },
      },
      receipt: receipt("browser.screenshot", "shot-2"),
      sessionId: "session_01",
    },
  });
  const code = await output.run([
    "session",
    "browser",
    "screenshot",
    "session_01",
    "--before",
    "artifact_01",
    "--command-id",
    "shot-2",
  ]);
  assert.equal(code, 0);
  assert.deepEqual(output.requests, [
    {
      method: "browser.screenshot",
      parameters: {
        before: "artifact_01",
        commandId: "shot-2",
        sessionId: "session_01",
      },
    },
  ]);
  const text = output.stdout.join("");
  assert.match(text, /Before:\s+artifact_01 a{64}/u);
  assert.match(text, /After:\s+artifact_02 b{64}/u);
  assert.match(text, /Viewport:\s+1280x800/u);
});

void test("session browser preview start sends the lease and prints the preview URL; stop says whether one ran", async () => {
  const started = answering({
    ok: true,
    result: {
      commandId: "preview-1",
      delivery: "new",
      method: "browser.preview.start",
      preview: {
        leaseId: "port_lease_01",
        port: 41_234,
        url: "http://127.0.0.1:41234/",
      },
      receipt: receipt("browser.preview.start", "preview-1"),
      sessionId: "session_01",
    },
  });
  const start = [
    "session",
    "browser",
    "preview",
    "start",
    "session_01",
    "--lease-id",
    "port_lease_01",
    "--command-id",
    "preview-1",
  ];
  assert.equal(await started.run(start), 0);
  assert.deepEqual(started.requests, [
    {
      method: "browser.preview.start",
      parameters: {
        commandId: "preview-1",
        leaseId: "port_lease_01",
        sessionId: "session_01",
      },
    },
  ]);
  assert.match(
    started.stdout.join(""),
    /URL:\s+http:\/\/127\.0\.0\.1:41234\/\n/u,
  );
  const stopped = answering({
    ok: true,
    result: {
      commandId: "stop-1",
      delivery: "new",
      method: "browser.preview.stop",
      receipt: receipt("browser.preview.stop", "stop-1"),
      sessionId: "session_01",
      stopped: false,
    },
  });
  const stop = [
    "session",
    "browser",
    "preview",
    "stop",
    "session_01",
    "--command-id",
    "stop-1",
  ];
  assert.equal(await stopped.run(stop), 0);
  assert.match(stopped.stdout.join(""), /Stopped:\s+no preview was running\n/u);
});
