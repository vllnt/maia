import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, before } from "node:test";

import type { TurnAttachmentPolicyResult } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import { readTurnAttachments } from "./attachments.js";

const png = Buffer.from("89504e470d0a1a0a0102", "hex");
const jpeg = Buffer.from("ffd8ffe0030405", "hex");
const gif = Buffer.from("GIF89a-bytes");

const policy = (
  overrides: Partial<TurnAttachmentPolicyResult> = {},
): TurnAttachmentPolicyResult => ({
  accepted: true,
  maxBytes: 64,
  mediaTypes: ["image/jpeg", "image/png"],
  method: "turn.attachment.policy",
  sessionId: "session_01",
  ...overrides,
});

let directory = "";
const at = (name: string) => join(directory, name);

before(async () => {
  directory = await mkdtemp(join(tmpdir(), "maia-attach-"));
  await writeFile(at("shot.png"), png);
  await writeFile(at("photo.jpg"), jpeg);
  await writeFile(at("anim.gif"), gif);
  await writeFile(at("notes.txt"), "plain text, not an image");
  await writeFile(at("big.png"), Buffer.concat([png, Buffer.alloc(200)]));
  await mkdir(at("folder"));
});

after(async () => {
  await rm(directory, { force: true, recursive: true });
});

const read = (paths: readonly string[], limits = policy()) =>
  Effect.runPromise(readTurnAttachments(paths, limits));

const refusal = async (paths: readonly string[], limits = policy()) => {
  const result = await read(paths, limits);
  assert.equal(result.ok, false);
  if (result.ok) throw new Error("expected a refusal");
  assert.equal(result.error.code, "turn_attachment_refused");
  assert.equal(result.error.retryable, false);
  return result.error.message;
};

void test("reads each file in order with its name and the type its bytes show", async () => {
  const result = await read([at("shot.png"), at("photo.jpg")]);
  assert.deepEqual(result, {
    ok: true,
    value: [
      {
        data: png.toString("base64"),
        mediaType: "image/png",
        name: "shot.png",
      },
      {
        data: jpeg.toString("base64"),
        mediaType: "image/jpeg",
        name: "photo.jpg",
      },
    ],
  });
});

void test("names the allow-list setting for a file whose type the Node does not accept", async () => {
  const message = await refusal([at("anim.gif")]);
  assert.match(message, /"anim\.gif" is image\/gif/u);
  assert.match(message, /node\.turn_attachment_types/u);
});

void test("refuses a file that is no image whatever its extension says", async () => {
  const message = await refusal([at("notes.txt")]);
  assert.match(message, /"notes\.txt" is application\/octet-stream/u);
});

void test("refuses a total over the size cap, naming the setting", async () => {
  const message = await refusal([at("big.png")]);
  assert.match(message, /accepts at most 64/u);
  assert.match(message, /node\.turn_attachment_max_bytes/u);
});

void test("refuses more files than a turn takes", async () => {
  const message = await refusal(
    Array.from({ length: 5 }, () => at("shot.png")),
  );
  assert.match(message, /at most 4 attachments; 5 were named/u);
});

void test("refuses every file when the Session's executor takes none", async () => {
  const message = await refusal(
    [at("missing.png")],
    policy({ accepted: false }),
  );
  assert.equal(message, "This Session's executor takes no attachments.");
});

void test("refuses a missing file or a directory without naming its path", async () => {
  const missing = await refusal([at("missing.png")]);
  const folder = await refusal([at("folder")]);
  assert.equal(missing, 'Attachment "missing.png" must name a readable file.');
  assert.equal(folder, 'Attachment "folder" must name a readable file.');
  assert.equal(missing.includes(directory), false);
});
