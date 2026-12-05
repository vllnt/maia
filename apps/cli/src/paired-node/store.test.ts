import assert from "node:assert/strict";
import {
  chmod,
  mkdir,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { MaiaClientError } from "@maiaos/sdk";
import * as ConfigProvider from "effect/ConfigProvider";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";

import { pairedOr } from "./client.js";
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
  effect: Effect.Effect<
    TValue,
    TError,
    FileSystem.FileSystem | SecureRandom.SecureRandom
  >,
) =>
  Effect.runPromise(
    effect.pipe(
      Effect.provide(NodeFileSystem.layer),
      Effect.provide(NodeCrypto.layer),
    ),
  );
const failure = <TValue, TError>(
  effect: Effect.Effect<
    TValue,
    TError,
    FileSystem.FileSystem | SecureRandom.SecureRandom
  >,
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

/** Runs `effect` with no environment: neither MAIA_HOME nor HOME. */
const homeless = <TValue, TError>(
  effect: Effect.Effect<
    TValue,
    TError,
    FileSystem.FileSystem | SecureRandom.SecureRandom
  >,
) =>
  effect.pipe(
    Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord({}))),
  );

// A CLI run with neither MAIA_HOME nor HOME, as a test harness runs it, keeps
// no paired Node: reads of every Node see none, and pairing names the cause.
void test("with neither MAIA_HOME nor HOME, no Node is paired and pairing says why", async () => {
  assert.deepEqual(await run(homeless(listPairedNodes("homeless"))), []);
  assert.ok(
    Option.isNone(await run(homeless(readPairedNode("homeless", "studio")))),
  );
  assert.ok(
    Option.isNone(
      await run(
        homeless(
          connectPairedNode({
            coordinator: false,
            name: "studio",
            profile: "homeless",
          }),
        ),
      ),
    ),
  );
  const refused = await failure(homeless(addAs("homeless", "studio")));
  assert.ok(refused instanceof MaiaClientError);
  assert.equal(refused.code, "invalid_request");
  assert.match(refused.message, /MAIA_HOME/u);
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
  assert.equal(open.message.includes(home), false);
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

/** A file of this user's own, closed to others, outside the paired folder. */
const ownFile = async (name: string, text: string) => {
  const path = join(home, name);
  await writeFile(path, text, { mode: 0o600 });
  return path;
};

void test("a linked credential or record, or a folder other users can reach, fails closed on every read", async () => {
  const linked = await seed("linked");
  await rm(join(linked, "studio.credential"));
  await symlink(
    await ownFile("key", `${"k".repeat(43)}\n`),
    join(linked, "studio.credential"),
  );
  const credential = await failure(
    connectPairedNode({
      coordinator: false,
      name: "studio",
      profile: "linked",
    }),
  );
  assert.ok(credential instanceof MaiaClientError);
  assert.equal(credential.code, "invalid_request");
  const record = await seed("linked-record");
  await rm(join(record, "studio.json"));
  await symlink(
    await ownFile("record.json", JSON.stringify({ ...RECORD, version: 1 })),
    join(record, "studio.json"),
  );
  const read = await failure(readPairedNode("linked-record", "studio"));
  assert.ok(read instanceof MaiaClientError);
  await chmod(await seed("open-folder"), 0o755);
  const listed = await failure(listPairedNodes("open-folder"));
  assert.ok(listed instanceof MaiaClientError);
  assert.equal(listed.message.includes(home), false);
});

void test("a paired Node that does not answer fails as that Node, never as this machine's", async () => {
  await seed("down");
  const down = await failure(
    connectPairedNode({ coordinator: false, name: "studio", profile: "down" }),
  );
  assert.ok(down instanceof MaiaClientError);
  assert.equal(down.remoteError?.code, "node_unavailable");
  assert.match(down.remoteError?.message ?? "", /studio/u);
});

void test("forget removes a record other users can read, and a credential left without its record", async () => {
  const open = await seed("open-forget", 0o644);
  assert.deepEqual(await run(forgetPairedNode("open-forget", "studio")), {
    name: "studio",
  });
  assert.deepEqual(await readdir(open), []);
  const lone = await seed("lone");
  await rm(join(lone, "studio.json"));
  assert.deepEqual(await run(forgetPairedNode("lone", "studio")), {
    name: "studio",
  });
  assert.deepEqual(await readdir(lone), []);
});

void test("a damaged credential fails as the paired Node's files, never as its silence", async () => {
  const folder = await seed("damaged");
  await writeFile(join(folder, "studio.credential"), "not a credential\n");
  const damaged = await failure(
    connectPairedNode({
      coordinator: false,
      name: "studio",
      profile: "damaged",
    }),
  );
  assert.ok(damaged instanceof MaiaClientError);
  assert.equal(damaged.code, "invalid_request");
  assert.match(damaged.message, /maia node pair remove studio/u);
});

void test("--node refuses a name both paired and registered over SSH before any request, and reaches a name paired alone", async () => {
  await seed("both");
  const reached: string[] = [];
  const connector = (registered: boolean) =>
    pairedOr({
      fallback: () => {
        reached.push("bridge");
        return Effect.die("the bridge is not reached");
      },
      name: "studio",
      profile: "both",
      registered: () => {
        reached.push("registry");
        return Effect.succeed(registered);
      },
    });
  const both = await failure(connector(true)({}));
  assert.ok(both instanceof MaiaClientError);
  assert.equal(both.remoteError?.code, "invalid_argument");
  assert.match(
    both.remoteError?.message ?? "",
    /maia node pair remove studio/u,
  );
  assert.deepEqual(reached, ["registry"]);
  const alone = await failure(connector(false)({}));
  assert.ok(alone instanceof MaiaClientError);
  assert.equal(alone.remoteError?.code, "node_unavailable");
});
