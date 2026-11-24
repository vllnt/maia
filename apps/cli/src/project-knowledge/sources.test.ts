import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  MAX_PROJECT_KNOWLEDGE_BYTES,
  MAX_PROJECT_KNOWLEDGE_CHUNK_BYTES,
  MAX_PROJECT_KNOWLEDGE_FILE_BYTES,
  MAX_PROJECT_KNOWLEDGE_FILES,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  chunksOf,
  manifestOf,
  readKnowledgeSources,
  sha256Of,
} from "./sources.js";

const inDirectory = async (
  use: (directory: string) => Promise<void>,
): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), "maia-knowledge-"));
  try {
    await use(directory);
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
};

const refusalOf = (paths: readonly string[]): Promise<string> =>
  Effect.runPromise(
    Effect.map(
      Effect.flip(readKnowledgeSources(paths)),
      ({ message }) => message,
    ),
  );

const read = (paths: readonly string[]) =>
  Effect.runPromise(readKnowledgeSources(paths));

const text = (value: string): Uint8Array => new TextEncoder().encode(value);

void test("a named file is stored under its own name with its bytes", async () => {
  await inDirectory(async (directory) => {
    await writeFile(join(directory, "guide.md"), "alpha");
    const sources = await read([join(directory, "guide.md")]);
    assert.deepEqual(
      sources.map(({ bytes, path }) => [path, Buffer.from(bytes).toString()]),
      [["guide.md", "alpha"]],
    );
  });
});

void test("a named folder is stored under its name with each file's place inside it", async () => {
  await inDirectory(async (directory) => {
    const folder = join(directory, "docs");
    await mkdir(join(folder, "deep"), { recursive: true });
    await writeFile(join(folder, "b.md"), "b");
    await writeFile(join(folder, "a.md"), "a");
    await writeFile(join(folder, "deep", "c.md"), "c");
    const sources = await read([folder]);
    assert.deepEqual(sources.map(({ path }) => path).toSorted(), [
      "docs/a.md",
      "docs/b.md",
      "docs/deep/c.md",
    ]);
  });
});

void test("a link is followed to the file it names", async () => {
  await inDirectory(async (directory) => {
    await writeFile(join(directory, "real.md"), "real");
    await symlink(join(directory, "real.md"), join(directory, "alias.md"));
    const sources = await read([join(directory, "alias.md")]);
    assert.deepEqual(
      sources.map(({ bytes, path }) => [path, Buffer.from(bytes).toString()]),
      [["alias.md", "real"]],
    );
  });
});

void test("an empty file is a source with no bytes", async () => {
  await inDirectory(async (directory) => {
    await writeFile(join(directory, "empty.md"), "");
    const [source] = await read([join(directory, "empty.md")]);
    assert.equal(source?.bytes.byteLength, 0);
  });
});

void test("a file over the per-file cap is refused before it is read, and the refusal names the cap", async () => {
  await inDirectory(async (directory) => {
    await writeFile(
      join(directory, "big.md"),
      new Uint8Array(MAX_PROJECT_KNOWLEDGE_FILE_BYTES + 1),
    );
    const message = await refusalOf([join(directory, "big.md")]);
    assert.match(message, /per-file cap of 1048576 bytes \(1 MiB\)/u);
    assert.match(message, /big\.md/u);
    assert.equal(message.includes(directory), false);
  });
});

void test("a file exactly at the per-file cap is accepted", async () => {
  await inDirectory(async (directory) => {
    await writeFile(
      join(directory, "edge.md"),
      new Uint8Array(MAX_PROJECT_KNOWLEDGE_FILE_BYTES).fill(97),
    );
    const [source] = await read([join(directory, "edge.md")]);
    assert.equal(source?.bytes.byteLength, MAX_PROJECT_KNOWLEDGE_FILE_BYTES);
  });
});

void test("more files than the file cap are refused, and the refusal names the cap", async () => {
  await inDirectory(async (directory) => {
    const folder = join(directory, "many");
    await mkdir(folder);
    await Promise.all(
      Array.from({ length: MAX_PROJECT_KNOWLEDGE_FILES + 1 }, (_, index) =>
        writeFile(join(folder, `f${String(index)}.md`), "x"),
      ),
    );
    assert.match(await refusalOf([folder]), /over the cap of 256 files/u);
  });
});

void test("exactly the file cap of files is accepted", async () => {
  await inDirectory(async (directory) => {
    const folder = join(directory, "many");
    await mkdir(folder);
    await Promise.all(
      Array.from({ length: MAX_PROJECT_KNOWLEDGE_FILES }, (_, index) =>
        writeFile(join(folder, `f${String(index)}.md`), "x"),
      ),
    );
    const sources = await read([folder]);
    assert.equal(sources.length, MAX_PROJECT_KNOWLEDGE_FILES);
  });
});

void test("files past the per-Project byte cap are refused, and the refusal names the cap", async () => {
  await inDirectory(async (directory) => {
    const folder = join(directory, "heavy");
    await mkdir(folder);
    const count =
      MAX_PROJECT_KNOWLEDGE_BYTES / MAX_PROJECT_KNOWLEDGE_FILE_BYTES;
    await Promise.all(
      Array.from({ length: count + 1 }, (_, index) =>
        writeFile(
          join(folder, `f${String(index)}.md`),
          new Uint8Array(MAX_PROJECT_KNOWLEDGE_FILE_BYTES).fill(97),
        ),
      ),
    );
    assert.match(
      await refusalOf([folder]),
      /per-Project cap of 16777216 bytes \(16 MiB\)/u,
    );
  });
});

void test("files totalling exactly the per-Project byte cap are accepted", async () => {
  await inDirectory(async (directory) => {
    const folder = join(directory, "full");
    await mkdir(folder);
    const count =
      MAX_PROJECT_KNOWLEDGE_BYTES / MAX_PROJECT_KNOWLEDGE_FILE_BYTES;
    await Promise.all(
      Array.from({ length: count }, (_, index) =>
        writeFile(
          join(folder, `f${String(index)}.md`),
          new Uint8Array(MAX_PROJECT_KNOWLEDGE_FILE_BYTES).fill(97),
        ),
      ),
    );
    const sources = await read([folder]);
    assert.equal(sources.length, count);
  });
});

void test("a file that is not valid UTF-8 is refused by its stored path, whatever else the add holds", async () => {
  await inDirectory(async (directory) => {
    const folder = join(directory, "docs");
    await mkdir(folder);
    await writeFile(join(folder, "good.md"), "alpha");
    await writeFile(join(folder, "bad.md"), Buffer.from("66ff6f", "hex"));
    const message = await refusalOf([folder]);
    assert.equal(message, "The file docs/bad.md is not valid UTF-8 text.");
    assert.equal(message.includes(directory), false);
  });
});

void test("a file with a NUL byte is refused by its stored path with the Node's words, whatever else the add holds", async () => {
  await inDirectory(async (directory) => {
    const folder = join(directory, "docs");
    await mkdir(folder);
    await writeFile(join(folder, "good.md"), "alpha");
    await writeFile(join(folder, "binary.md"), Buffer.from("610062", "hex"));
    const message = await refusalOf([folder]);
    assert.equal(
      message,
      "The file docs/binary.md holds a NUL byte, so it is not text.",
    );
    assert.equal(message.includes(directory), false);
  });
});

void test("a file that opens with a byte order mark is valid UTF-8 and keeps the mark", async () => {
  await inDirectory(async (directory) => {
    const bytes = Buffer.from("efbbbf61", "hex");
    await writeFile(join(directory, "bom.md"), bytes);
    const [source] = await read([join(directory, "bom.md")]);
    assert.deepEqual([...(source?.bytes ?? [])], [...bytes]);
  });
});

void test("two files that would share a stored path are refused", async () => {
  await inDirectory(async (directory) => {
    await mkdir(join(directory, "one"));
    await mkdir(join(directory, "two"));
    await writeFile(join(directory, "one", "guide.md"), "1");
    await writeFile(join(directory, "two", "guide.md"), "2");
    assert.equal(
      await refusalOf([
        join(directory, "one", "guide.md"),
        join(directory, "two", "guide.md"),
      ]),
      "Two files would be stored at guide.md; rename one.",
    );
  });
});

void test("a path that does not exist is refused without naming the machine's location", async () => {
  await inDirectory(async (directory) => {
    const message = await refusalOf([join(directory, "missing.md")]);
    assert.equal(
      message,
      "A named file or folder does not exist or cannot be read.",
    );
  });
});

void test("an entry that is no file and no folder is refused and named by its stored path", async () => {
  await inDirectory(async (directory) => {
    const pipe = join(directory, "pipe.md");
    execFileSync("mkfifo", [pipe]);
    assert.equal(
      await refusalOf([pipe]),
      "The path pipe.md is not a readable file or folder.",
    );
  });
});

void test("a folder with a link back to itself ends in a refusal, not a walk without end", async () => {
  await inDirectory(async (directory) => {
    const folder = join(directory, "loop");
    await mkdir(folder);
    await symlink(folder, join(folder, "again"));
    assert.match(await refusalOf([folder]), /^(The add visits|A named file)/u);
  });
});

void test("a tree with more entries than one add may visit is refused", async () => {
  await inDirectory(async (directory) => {
    const folder = join(directory, "wide");
    await mkdir(folder);
    await Promise.all(
      Array.from({ length: 4 * MAX_PROJECT_KNOWLEDGE_FILES + 1 }, (_, index) =>
        mkdir(join(folder, `d${String(index)}`)),
      ),
    );
    assert.match(
      await refusalOf([folder]),
      /visits more than 1024 entries; name fewer files or folders\./u,
    );
  });
});

void test("a manifest names each file's place, length and sha256 digest", () => {
  assert.equal(
    sha256Of(text("abc")),
    "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
  assert.deepEqual(manifestOf([{ bytes: text("abc"), path: "a.md" }]), [
    {
      bytes: 3,
      path: "a.md",
      sha256:
        "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    },
  ]);
});

void test("a manifest lists the files in path order whatever order they were read in", () => {
  const paths = ["m.md", "c.md", "docs/x.md", "a.md", "Z.md"].map((path) => ({
    bytes: text(path),
    path,
  }));
  assert.deepEqual(
    manifestOf(paths).map(({ path }) => path),
    ["Z.md", "a.md", "c.md", "docs/x.md", "m.md"],
  );
});

void test("a file travels in chunks of at most the chunk size, in order, with their offsets", () => {
  const size = MAX_PROJECT_KNOWLEDGE_CHUNK_BYTES;
  const source = {
    bytes: Uint8Array.from({ length: 2 * size + 1 }, (_, index) => index % 251),
    path: "big.md",
  };
  const chunks = chunksOf(source);
  assert.deepEqual(
    chunks.map(({ bytes, offset, path }) => [path, offset, bytes.byteLength]),
    [
      ["big.md", 0, size],
      ["big.md", size, size],
      ["big.md", 2 * size, 1],
    ],
  );
  assert.deepEqual(
    Buffer.concat(chunks.map(({ bytes }) => bytes)),
    Buffer.from(source.bytes),
  );
});

void test("a file of exactly one chunk is one chunk and an empty file has none", () => {
  assert.equal(
    chunksOf({
      bytes: new Uint8Array(MAX_PROJECT_KNOWLEDGE_CHUNK_BYTES),
      path: "a.md",
    }).length,
    1,
  );
  assert.deepEqual(chunksOf({ bytes: new Uint8Array(0), path: "a.md" }), []);
});
