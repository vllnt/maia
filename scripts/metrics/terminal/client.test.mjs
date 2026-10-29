import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import test from "node:test";

import { clientCommand, markerWatchers, shellQuote } from "./client.mjs";

void test("quotes the attach command for script(1) and sizes the PTY first", () => {
  assert.equal(shellQuote("it's"), `'it'\\''s'`);
  assert.equal(
    clientCommand(["/usr/bin/othertool1", "-L", "a b"], {
      columns: 200,
      environment: {},
      rows: 50,
    }),
    "stty cols 200 rows 50 && exec '/usr/bin/othertool1' '-L' 'a b'",
  );
});

void test("settles once every marker arrived, even split across reads", async () => {
  const watchers = markerWatchers();
  const seen = watchers.add(["@@A@@", "@@β@@"], 1000);
  const bytes = Buffer.from("x@@A@@ y@@β@@", "utf8");
  // Byte 11 falls inside β.
  watchers.scan(bytes.subarray(0, 11));
  watchers.scan(bytes.subarray(11));
  assert.equal(typeof (await seen), "number");
});

void test("fails a watcher on timeout or when the client ends", async () => {
  const watchers = markerWatchers();
  await assert.rejects(
    watchers.add(["@@never@@"], 10),
    /drew no @@never@@ within 10 ms/u,
  );
  const waiting = watchers.add(["@@B@@"], 1000);
  watchers.fail(new Error("the client exited (1)"));
  await assert.rejects(waiting, /exited/u);
});

void test("ignores a marker that arrived before the watcher", async () => {
  const watchers = markerWatchers();
  watchers.scan(Buffer.from("@@A@@", "utf8"));
  const late = watchers.add(["@@A@@"], 30);
  watchers.scan(Buffer.from("x", "utf8"));
  await assert.rejects(late, /drew no @@A@@/u);
  const next = watchers.add(["@@A@@"], 1000);
  watchers.scan(Buffer.from("@@A@@", "utf8"));
  assert.equal(typeof (await next), "number");
});
