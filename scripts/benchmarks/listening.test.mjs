import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { writeProc } from "../fixtures/bench-stories/fakes/fake-proc.mjs";

import { listeningSockets } from "./listening.mjs";

const scratch = mkdtempSync(join(tmpdir(), "maia-listening-"));
test.after(() => {
  rmSync(scratch, { force: true, recursive: true });
});

void test("a process tree listens on the sockets its processes hold, decoded, sorted and once each", () => {
  const proc = writeProc(
    join(scratch, "tree"),
    [
      { parent: 1, pid: 40, sockets: ["127.0.0.1:4100", "[::1]:4101"] },
      { parent: 40, pid: 41, sockets: ["127.0.0.2:5000", "[::]:5001"] },
      { parent: 41, pid: 42, sockets: ["0.0.0.0:80", "[fe80::12:ab]:6000"] },
    ],
    ["10.0.0.9:22", "[2001:db8::1]:443"],
  );
  assert.deepEqual(listeningSockets(40, proc), [
    "0.0.0.0:80",
    "127.0.0.1:4100",
    "127.0.0.2:5000",
    "[::1]:4101",
    "[::]:5001",
    "[fe80::12:ab]:6000",
  ]);
  assert.deepEqual(listeningSockets(41, proc), [
    "0.0.0.0:80",
    "127.0.0.2:5000",
    "[::]:5001",
    "[fe80::12:ab]:6000",
  ]);
});

void test("a socket the tree holds that is not listening, and a process that is gone, count nothing", () => {
  const proc = writeProc(join(scratch, "connected"), [
    { parent: 1, pid: 50, sockets: ["127.0.0.1:4100"] },
  ]);
  symlinkSync("socket:[7100]", join(proc, "50", "fd", "99"));
  appendFileSync(
    join(proc, "50", "net", "tcp"),
    "1: 0100007F:1005 0100007F:D431 01 00000000:00000000 00:00000000 00000000 1000 0 7100 1\n",
  );
  assert.deepEqual(listeningSockets(50, proc), ["127.0.0.1:4100"]);
  assert.deepEqual(listeningSockets(99, proc), []);
});
