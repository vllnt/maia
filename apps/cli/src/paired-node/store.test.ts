import assert from "node:assert/strict";
import { chmod, mkdir, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { MaiaClientError } from "@maiaos/sdk";
import type * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";

import {
  addPairedNode,
  connectPairedNode,
  forgetPairedNode,
  listPairedNodes,
  readPairedNode,
} from "./store.js";

// The test environment gives each process a new MAIA_HOME; each test uses a
// profile of its own inside it.
const home = process.env.MAIA_HOME ?? "";
const folderOf = (profile: string) => join(home, "clients", profile, "nodes");

const run = <TValue, TError>(
  effect: Effect.Effect<TValue, TError, Crypto.Crypto | FileSystem.FileSystem>,
) =>
  Effect.runPromise(
    effect.pipe(
      Effect.provide(NodeFileSystem.layer),
      Effect.provide(NodeCrypto.layer),
    ),
  );
const failure = <TValue, TError>(
  effect: Effect.Effect<TValue, TError, Crypto.Crypto | FileSystem.FileSystem>,
) => run(Effect.flip(effect));

const RECORD = {
  clientId: "laptop",
  expiresAt: "2027-03-01T00:00:00.000Z",
  name: "studio",
  origin: "http://127.0.0.1:9",
  pairingId: "pairing_1",
  role: "operator",
} as const;

/** A paired Node as a named redemption leaves it, its record at `recordMode`. */
const seed = async (profile: string, recordMode = 0o600) => {
  const folder = folderOf(profile);
  await mkdir(folder, { mode: 0o700, recursive: true });
  const record = join(folder, "studio.json");
  const credential = join(folder, "studio.credential");
  await writeFile(record, JSON.stringify({ ...RECORD, version: 1 }));
  await writeFile(credential, `${"s".repeat(43)}\n`);
  await Promise.all([chmod(record, recordMode), chmod(credential, 0o600)]);
  return folder;
};

const addAs = (profile: string, name: string) =>
  addPairedNode({
    clientId: "laptop",
    code: "c".repeat(43),
    commandId: "command_add",
    name,
    origin: "http://127.0.0.1:9",
    profile,
  });

void test("an unpaired profile lists no Node and reaches none by name", async () => {
  assert.deepEqual(await run(listPairedNodes("empty")), []);
  assert.ok(Option.isNone(await run(readPairedNode("empty", "studio"))));
  assert.ok(
    Option.isNone(
      await run(
        connectPairedNode({
          coordinator: false,
          name: "studio",
          profile: "empty",
        }),
      ),
    ),
  );
});

void test("a name the registry refuses, or 'local', fails before any folder or request", async () => {
  const errors = await Promise.all(
    ["local", "Studio", "-studio", ""].map((name) =>
      failure(addAs("names", name)),
    ),
  );
  errors.forEach((error) => {
    assert.ok(error instanceof MaiaClientError);
    assert.equal(error.code, "invalid_request");
  });
  await assert.rejects(stat(folderOf("names")));
});

void test("a paired Node reads back by name and in the list; a name already paired fails before its code reaches a Node", async () => {
  await seed("kept");
  assert.deepEqual(await run(listPairedNodes("kept")), [RECORD]);
  assert.deepEqual(
    Option.getOrUndefined(await run(readPairedNode("kept", "studio"))),
    RECORD,
  );
  const again = await failure(addAs("kept", "studio"));
  assert.ok(again instanceof MaiaClientError);
  assert.equal(again.code, "invalid_request");
  assert.match(again.message, /maia node pair remove studio/u);
});

void test("a record other users can read fails closed, and so does a coordinator", async () => {
  await seed("open", 0o644);
  const open = await failure(readPairedNode("open", "studio"));
  assert.ok(open instanceof MaiaClientError);
  assert.equal(open.code, "invalid_request");
  await seed("marked");
  const marked = await failure(
    connectPairedNode({ coordinator: true, name: "studio", profile: "marked" }),
  );
  assert.ok(marked instanceof MaiaClientError);
  assert.equal(marked.remoteError?.code, "role_denied");
});

void test("forget removes the record and the credential, and refuses a name never paired", async () => {
  const folder = await seed("gone");
  assert.deepEqual(await run(forgetPairedNode("gone", "studio")), RECORD);
  assert.deepEqual(await readdir(folder), []);
  const unknown = await failure(forgetPairedNode("gone", "studio"));
  assert.ok(unknown instanceof MaiaClientError);
  assert.equal(unknown.code, "invalid_request");
});
