import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  MaiaClientError,
  type MaiaTransport,
  MAX_PROJECT_KNOWLEDGE_CHUNK_BYTES,
  MAX_PROJECT_KNOWLEDGE_FILE_BYTES,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import { type CliIo, makeCli } from "../index.js";
import {
  NO_REMOTE_NODES,
  type ScriptedAnswer,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../testing/scripted-node.js";

import { sha256Of } from "./sources.js";

const at = "2026-10-02T12:00:00.000Z";
const validUntil = "2026-10-02T12:00:30.000Z";
const projectId = "project_01";
const commandId = "command_knowledge";
const actorId = "actor_local_user";
const inputDigest = `sha256:${"b".repeat(64)}`;
const proof = "p".repeat(43);
const ADD = "project.knowledge.add";
const REMOVE = "project.knowledge.remove";

type Manifest = readonly {
  readonly bytes: number;
  readonly path: string;
  readonly sha256: string;
}[];

const encode = (value: string): Uint8Array => new TextEncoder().encode(value);

const entry = (path: string, content: string | Uint8Array) => {
  const bytes = typeof content === "string" ? encode(content) : content;
  return { bytes: bytes.byteLength, path, sha256: sha256Of(bytes) };
};

const field = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, name)
    : undefined;

const methodOf = (payload: unknown): string => {
  const method = field(payload, "method");
  return typeof method === "string" ? method : "";
};

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null
    ? Object.fromEntries(Object.entries(value))
    : {};

const text = (value: unknown): string =>
  typeof value === "string" ? value : "";

const totals = (files: Manifest) => ({
  fileCount: files.length,
  totalBytes: files.reduce((sum, { bytes }) => sum + bytes, 0),
});

const receiptOf = (method: string) => ({
  actorId,
  aggregateRevision: "4",
  commandId,
  createdAt: at,
  eventCursor: "9",
  method,
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: projectId, type: "project-knowledge" },
  updatedAt: at,
});

const refusal = (code: string, message: string): ScriptedAnswer => ({
  error: { code, message, retryable: false },
  ok: false,
});

const succeeded = (result: unknown): ScriptedAnswer => ({ ok: true, result });

/** What the scripted Node holds and which of its answers a test replaces. */
type Script = {
  /** The manifest an add's preview and commit report. */
  readonly files: Manifest;
  /** The manifest a preview answers with when it differs from the request. */
  readonly previewed?: Manifest;
  /** An answer a test gives a method in place of the scripted one. */
  readonly refusals: Readonly<Record<string, ScriptedAnswer>>;
  /** The files the Project stores now. */
  readonly stored: Manifest;
};

const answering =
  (script: Script) =>
  (payload: unknown): ScriptedAnswer => {
    const method = methodOf(payload);
    const parameters = record(field(payload, "parameters"));
    const refused = script.refusals[method];
    if (refused !== undefined) return refused;
    switch (method) {
      case "project.knowledge.list":
        return succeeded({
          ...totals(script.stored),
          files: script.stored.map((file) => ({ ...file, updatedAt: at })),
          inContext: true,
          method,
          projectId,
          revision: "3",
        });
      case `${ADD}.preview`: {
        const files = script.previewed ?? script.files;
        return succeeded({
          ...parameters,
          ...totals(files),
          actorId,
          files,
          inputDigest,
          method,
          proof,
          replaced: 0,
          validUntil,
        });
      }
      case `${ADD}.confirm`:
        return succeeded({
          actorId,
          commandId: parameters.commandId,
          expectedRevision: parameters.expectedRevision,
          inputDigest,
          method,
          projectId: parameters.projectId,
          uploadExpiresAt: validUntil,
        });
      case `${ADD}.chunk`:
        return succeeded({
          bytes: Buffer.from(text(parameters.data), "base64").byteLength,
          commandId,
          method,
          offset: parameters.offset,
          path: parameters.path,
        });
      case `${ADD}.commit`:
        return succeeded({
          ...totals(script.files),
          actorId,
          added: script.files.length,
          commandId,
          delivery: "new",
          expectedRevision: "3",
          method,
          projectId,
          receipt: receiptOf(method),
          replaced: 0,
          revision: "4",
        });
      case `${REMOVE}.preview`:
        return succeeded({
          ...parameters,
          ...totals(script.stored),
          actorId,
          inputDigest,
          method,
          proof,
          validUntil,
        });
      case `${REMOVE}.confirm`:
        return succeeded({
          ...totals(script.stored),
          actorId,
          commandId,
          delivery: "new",
          expectedRevision: "3",
          inputDigest,
          method,
          projectId,
          receipt: receiptOf(method),
          removed: 1,
          revision: "4",
        });
      default:
        return refusal("frame_invalid", `Unscripted request ${method}.`);
    }
  };

const NO_FILES: Manifest = [];
const script = (given: Partial<Script> = {}): Script => ({
  files: NO_FILES,
  refusals: {},
  stored: [entry("old.md", "old")],
  ...given,
});

type Terminal = {
  readonly answers?: readonly string[];
};

/** The CLI over a scripted Node that records request payloads; stdin is `input` as JSON. */
const fixture = (
  transport: (requests: unknown[]) => MaiaTransport,
  input: unknown = {},
  terminal: Terminal = {},
) => {
  const requests: unknown[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const answers = [...(terminal.answers ?? [])];
  const io: CliIo = {
    interactive: terminal.answers !== undefined,
    prompt: () => Effect.sync(() => answers.shift()),
    stderr: (line) => {
      stderr.push(line);
    },
    stdin: () => Effect.sync(() => JSON.stringify(input)),
    stdout: (line) => {
      stdout.push(line);
    },
  };
  const cli = makeCli(
    scriptedDependencies(
      scriptedConnector(scriptedConnection(transport(requests))),
      NO_REMOTE_NODES,
    ),
  );
  return {
    methods: () => requests.map(methodOf),
    requests,
    run: (argv: readonly string[]) => Effect.runPromise(cli(argv, "0.0.0", io)),
    stderr,
    stdout,
  };
};

const withNode = (given: Script, input?: unknown, terminal?: Terminal) =>
  fixture(
    (requests) => scriptedTransport(answering(given), requests),
    input,
    terminal,
  );

const parameters = (payload: unknown): Record<string, unknown> =>
  record(field(payload, "parameters"));

const requestOf = (
  output: { readonly requests: readonly unknown[] },
  method: string,
): Record<string, unknown> => {
  const found = output.requests.find((payload) => methodOf(payload) === method);
  return parameters(found);
};

const errorLine = (output: { readonly stderr: readonly string[] }) => {
  const line = output.stderr.join("").trim().split("\n").at(-1) ?? "";
  return record(JSON.parse(line));
};

const inDirectory = async (
  use: (directory: string) => Promise<void>,
): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), "maia-knowledge-cli-"));
  try {
    await use(directory);
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
};

const ADD_BASE = ["--json", "project", "knowledge", "add", projectId] as const;
const REMOVE_BASE = [
  "--json",
  "project",
  "knowledge",
  "rm",
  projectId,
] as const;
const FIXED = ["--command-id", commandId, "--expected-revision", "3"] as const;

void test("list reads one Project's set and prints the lossless result, then a summary line and a line per file", async () => {
  const stored = [entry("docs/a.md", "alpha")];
  const output = withNode(script({ stored }));
  assert.equal(
    await output.run([
      "--json",
      "project",
      "knowledge",
      "list",
      "--project",
      projectId,
    ]),
    0,
  );
  assert.deepEqual(output.requests, [
    { method: "project.knowledge.list", parameters: { projectId } },
  ]);
  const printed = record(JSON.parse(output.stdout.join("")));
  assert.equal(printed.ok, true);
  assert.equal(field(printed.result, "command"), "project.knowledge.list");
  const text = withNode(script({ stored }));
  assert.equal(
    await text.run(["project", "knowledge", "list", "--project", projectId]),
    0,
  );
  assert.equal(
    text.stdout.join(""),
    `${projectId}\trevision=3\tfiles=1\tbytes=5\tinContext=yes\n` +
      `docs/a.md\t5\t${stored[0]?.sha256 ?? ""}\t${at}\n`,
  );
});

void test("list needs --project and takes no positional argument", async () => {
  const output = withNode(script());
  const codes = await Promise.all(
    [
      ["list"],
      ["list", projectId],
      ["list", "--project", projectId, projectId],
    ].map((tokens) =>
      output.run(["--json", "project", "knowledge", ...tokens]),
    ),
  );
  assert.deepEqual(codes, [64, 64, 64]);
  assert.deepEqual(output.requests, []);
  assert.match(
    text(field(errorLine(output).error, "message")),
    /The command takes no positional arguments\./u,
  );
  const missing = withNode(script());
  assert.equal(
    await missing.run(["--json", "project", "knowledge", "list"]),
    64,
  );
  assert.match(
    text(field(errorLine(missing).error, "message")),
    /Pass --project: No registered Project contains this folder/u,
  );
});

void test("add --dry-run sends a manifest of path, size and digest and no bytes", async () => {
  await inDirectory(async (directory) => {
    await writeFile(join(directory, "guide.md"), "alpha");
    const output = withNode(script({ files: [entry("guide.md", "alpha")] }));
    assert.equal(
      await output.run([
        ...ADD_BASE,
        join(directory, "guide.md"),
        "--dry-run",
        ...FIXED,
      ]),
      0,
    );
    assert.deepEqual(output.requests, [
      {
        method: `${ADD}.preview`,
        parameters: {
          commandId,
          expectedRevision: "3",
          files: [entry("guide.md", "alpha")],
          projectId,
        },
      },
    ]);
    const printed = record(JSON.parse(output.stdout.join("")));
    assert.equal(field(printed.result, "command"), `${ADD}.preview`);
    assert.equal(field(field(printed.result, "result"), "proof"), proof);
  });
});

void test("add --dry-run in text names what the set holds after it, never the proof", async () => {
  await inDirectory(async (directory) => {
    await writeFile(join(directory, "guide.md"), "alpha");
    const output = withNode(script({ files: [entry("guide.md", "alpha")] }));
    assert.equal(
      await output.run([
        "project",
        "knowledge",
        "add",
        projectId,
        join(directory, "guide.md"),
        "--dry-run",
        ...FIXED,
      ]),
      0,
    );
    const printed = output.stdout.join("");
    assert.match(printed, /^project_01\tadd\trevision=3\treplaces=0\t/u);
    assert.equal(printed.includes(proof), false);
  });
});

void test("add reads the set's revision first when none is given, and a retry's command ID needs the revision of its first attempt", async () => {
  await inDirectory(async (directory) => {
    await writeFile(join(directory, "guide.md"), "alpha");
    const path = join(directory, "guide.md");
    const output = withNode(script({ files: [entry("guide.md", "alpha")] }));
    assert.equal(await output.run([...ADD_BASE, path, "--dry-run"]), 0);
    assert.deepEqual(output.methods(), [
      "project.knowledge.list",
      `${ADD}.preview`,
    ]);
    const previewed = requestOf(output, `${ADD}.preview`);
    assert.equal(previewed.expectedRevision, "3");
    assert.match(text(previewed.commandId), /^command_[0-9a-f]{32}$/u);
    const retry = withNode(script());
    assert.equal(
      await retry.run([
        ...ADD_BASE,
        path,
        "--dry-run",
        "--command-id",
        commandId,
      ]),
      64,
    );
    assert.match(
      text(field(errorLine(retry).error, "message")),
      /'--command-id' needs '--expected-revision'/u,
    );
    assert.deepEqual(retry.requests, []);
  });
});

void test("add --yes of a folder stores each file under its place in the folder: preview, confirm, every chunk in order, then the commit", async () => {
  await inDirectory(async (directory) => {
    const folder = join(directory, "docs");
    await mkdir(folder);
    const big = new Uint8Array(MAX_PROJECT_KNOWLEDGE_CHUNK_BYTES + 10).map(
      (_, index) => 33 + (index % 90),
    );
    await writeFile(join(folder, "a.md"), "alpha");
    await writeFile(join(folder, "big.md"), big);
    const files = [entry("docs/a.md", "alpha"), entry("docs/big.md", big)];
    const output = withNode(script({ files }));
    assert.equal(await output.run([...ADD_BASE, folder, "--yes", ...FIXED]), 0);
    assert.deepEqual(output.methods(), [
      `${ADD}.preview`,
      `${ADD}.confirm`,
      `${ADD}.chunk`,
      `${ADD}.chunk`,
      `${ADD}.chunk`,
      `${ADD}.commit`,
    ]);
    assert.deepEqual(requestOf(output, `${ADD}.confirm`), {
      commandId,
      expectedRevision: "3",
      files,
      inputDigest,
      projectId,
      proof,
      validUntil,
    });
    const chunks = output.requests
      .filter((payload) => methodOf(payload) === `${ADD}.chunk`)
      .map(parameters);
    assert.deepEqual(
      chunks.map(({ offset, path }) => [path, offset]),
      [
        ["docs/a.md", 0],
        ["docs/big.md", 0],
        ["docs/big.md", MAX_PROJECT_KNOWLEDGE_CHUNK_BYTES],
      ],
    );
    chunks.forEach((chunk) => {
      const piece = Buffer.from(text(chunk.data), "base64");
      assert.equal(chunk.sha256, sha256Of(piece));
      assert.equal(chunk.commandId, commandId);
      assert.equal(chunk.projectId, projectId);
    });
    assert.deepEqual(
      Buffer.concat(
        chunks
          .filter(({ path }) => path === "docs/big.md")
          .map(({ data }) => Buffer.from(text(data), "base64")),
      ),
      Buffer.from(big),
    );
    assert.deepEqual(requestOf(output, `${ADD}.commit`), {
      commandId,
      projectId,
    });
    const printed = record(JSON.parse(output.stdout.join("")));
    assert.equal(field(printed.result, "command"), `${ADD}.commit`);
    assert.equal(field(field(printed.result, "result"), "added"), 2);
  });
});

void test("add of an empty file sends no chunk and still commits", async () => {
  await inDirectory(async (directory) => {
    await writeFile(join(directory, "empty.md"), "");
    const output = withNode(script({ files: [entry("empty.md", "")] }));
    assert.equal(
      await output.run([
        ...ADD_BASE,
        join(directory, "empty.md"),
        "--yes",
        ...FIXED,
      ]),
      0,
    );
    assert.deepEqual(output.methods(), [
      `${ADD}.preview`,
      `${ADD}.confirm`,
      `${ADD}.commit`,
    ]);
  });
});

void test("add stops at the first chunk the Node refuses and never commits", async () => {
  await inDirectory(async (directory) => {
    await writeFile(join(directory, "a.md"), "alpha");
    await writeFile(join(directory, "b.md"), "beta");
    const output = withNode(
      script({
        files: [entry("a.md", "alpha"), entry("b.md", "beta")],
        refusals: {
          [`${ADD}.chunk`]: refusal(
            "frame_invalid",
            "The chunk digest does not match its bytes.",
          ),
        },
      }),
    );
    const code = await output.run([
      ...ADD_BASE,
      join(directory, "a.md"),
      join(directory, "b.md"),
      "--yes",
      ...FIXED,
    ]);
    assert.notEqual(code, 0);
    assert.deepEqual(output.methods(), [
      `${ADD}.preview`,
      `${ADD}.confirm`,
      `${ADD}.chunk`,
    ]);
    assert.equal(field(errorLine(output).error, "code"), "frame_invalid");
  });
});

void test("a refused confirmation sends no chunk", async () => {
  await inDirectory(async (directory) => {
    await writeFile(join(directory, "a.md"), "alpha");
    const output = withNode(
      script({
        files: [entry("a.md", "alpha")],
        refusals: {
          [`${ADD}.confirm`]: refusal("conflict", "The preview expired."),
        },
      }),
    );
    const code = await output.run([
      ...ADD_BASE,
      join(directory, "a.md"),
      "--yes",
      ...FIXED,
    ]);
    assert.notEqual(code, 0);
    assert.deepEqual(output.methods(), [`${ADD}.preview`, `${ADD}.confirm`]);
  });
});

void test("a file over the per-file cap is refused before any request and the refusal names the cap", async () => {
  await inDirectory(async (directory) => {
    await writeFile(
      join(directory, "big.md"),
      new Uint8Array(MAX_PROJECT_KNOWLEDGE_FILE_BYTES + 1),
    );
    const output = withNode(script());
    assert.equal(
      await output.run([...ADD_BASE, join(directory, "big.md"), "--dry-run"]),
      64,
    );
    assert.match(
      text(field(errorLine(output).error, "message")),
      /per-file cap of 1048576 bytes \(1 MiB\)/u,
    );
    assert.deepEqual(output.requests, []);
  });
});

void test("a file that is not valid UTF-8 is refused before any request, even beside a valid one, in every mode", async () => {
  await inDirectory(async (directory) => {
    await writeFile(join(directory, "a.md"), "alpha");
    await writeFile(join(directory, "bad.md"), Buffer.from("66ff", "hex"));
    await Promise.all(
      (["--dry-run", "--yes"] as const).map(async (mode) => {
        const output = withNode(script());
        assert.equal(
          await output.run([
            ...ADD_BASE,
            join(directory, "a.md"),
            join(directory, "bad.md"),
            mode,
            ...FIXED,
          ]),
          64,
        );
        assert.equal(
          text(field(errorLine(output).error, "message")),
          "The file bad.md is not valid UTF-8 text.",
        );
        assert.deepEqual(output.requests, []);
      }),
    );
  });
});

void test("a file with a NUL byte is refused before any request, even beside a valid one, in every mode", async () => {
  await inDirectory(async (directory) => {
    await writeFile(join(directory, "a.md"), "alpha");
    await writeFile(join(directory, "bad.md"), Buffer.from("6100", "hex"));
    await Promise.all(
      (["--dry-run", "--yes"] as const).map(async (mode) => {
        const output = withNode(script());
        assert.equal(
          await output.run([
            ...ADD_BASE,
            join(directory, "a.md"),
            join(directory, "bad.md"),
            mode,
            ...FIXED,
          ]),
          64,
        );
        assert.equal(
          text(field(errorLine(output).error, "message")),
          "The file bad.md holds a NUL byte, so it is not text.",
        );
        assert.deepEqual(output.requests, []);
      }),
    );
  });
});

void test("a cap the Node enforces reaches the person with the Node's own words", async () => {
  await inDirectory(async (directory) => {
    await writeFile(join(directory, "a.md"), "alpha");
    const message =
      "The Project would hold 257 files, over the cap of 256 files.";
    const output = withNode(
      script({
        refusals: { [`${ADD}.preview`]: refusal("frame_invalid", message) },
      }),
    );
    const code = await output.run([
      ...ADD_BASE,
      join(directory, "a.md"),
      "--dry-run",
      ...FIXED,
    ]);
    assert.notEqual(code, 0);
    assert.equal(text(field(errorLine(output).error, "message")), message);
    assert.deepEqual(output.methods(), [`${ADD}.preview`]);
  });
});

void test("the confirmation mode is read before any file or request: a missing path never hides it", async () => {
  const missing = join(tmpdir(), "maia-knowledge-cli-missing", "gone.md");
  const output = withNode(script());
  assert.equal(await output.run([...ADD_BASE, missing]), 64);
  assert.match(
    text(field(errorLine(output).error, "message")),
    /No person can confirm here/u,
  );
  const both = withNode(script());
  assert.equal(
    await both.run([...ADD_BASE, missing, "--yes", "--dry-run"]),
    64,
  );
  assert.match(
    text(field(errorLine(both).error, "message")),
    /Use one of '--confirm-stdin', '--dry-run', '--yes'\./u,
  );
  assert.deepEqual([...output.requests, ...both.requests], []);
  const absent = withNode(script());
  assert.equal(await absent.run([...ADD_BASE, missing, "--dry-run"]), 64);
  assert.match(
    text(field(errorLine(absent).error, "message")),
    /does not exist or cannot be read/u,
  );
});

void test("add needs a Project and at least one file", async () => {
  const output = withNode(script());
  const codes = await Promise.all(
    [
      ["--json", "project", "knowledge", "add", "--dry-run"],
      ["--json", "project", "knowledge", "add", projectId, "--dry-run"],
      ["--json", "project", "knowledge", "rm", projectId, "--dry-run"],
      [
        "--json",
        "project",
        "knowledge",
        "add",
        projectId,
        "a.md",
        "--dry-run",
        "--bogus",
      ],
    ].map((argv) => output.run(argv)),
  );
  assert.deepEqual(codes, [64, 64, 64, 64]);
  assert.deepEqual(output.requests, []);
});

/** The preview a Node answers an add with, as `--json --dry-run` prints it. */
const addPreview = (
  files: Manifest,
  project = projectId,
): Record<string, unknown> => ({
  actorId,
  commandId,
  expectedRevision: "3",
  files,
  inputDigest,
  method: `${ADD}.preview`,
  projectId: project,
  proof,
  validUntil,
  ...totals(files),
  replaced: 0,
});

void test("add --confirm-stdin confirms the piped preview for the same files: confirm, chunks and commit, with no new preview", async () => {
  await inDirectory(async (directory) => {
    await writeFile(join(directory, "a.md"), "alpha");
    const files = [entry("a.md", "alpha")];
    const preview = {
      actorId,
      commandId,
      expectedRevision: "3",
      fileCount: 1,
      files,
      inputDigest,
      method: `${ADD}.preview`,
      projectId,
      proof,
      replaced: 0,
      totalBytes: 5,
      validUntil,
    };
    const output = withNode(script({ files }), preview);
    assert.equal(
      await output.run([
        ...ADD_BASE,
        join(directory, "a.md"),
        "--confirm-stdin",
      ]),
      0,
    );
    assert.deepEqual(output.methods(), [
      `${ADD}.confirm`,
      `${ADD}.chunk`,
      `${ADD}.commit`,
    ]);
  });
});

void test("add --confirm-stdin refuses a preview of other files or another Project before any request", async () => {
  await inDirectory(async (directory) => {
    await writeFile(join(directory, "a.md"), "alpha");
    const piped = [
      addPreview([entry("a.md", "alphb")]),
      addPreview([entry("renamed.md", "alpha")]),
      addPreview([entry("a.md", "alpha"), entry("b.md", "beta")]),
      addPreview([entry("a.md", "alpha")], "project_02"),
    ];
    const results = await Promise.all(
      piped.map(async (input) => {
        const output = withNode(script(), input);
        const code = await output.run([
          ...ADD_BASE,
          join(directory, "a.md"),
          "--confirm-stdin",
        ]);
        return [code, output.requests.length, errorLine(output).error];
      }),
    );
    results.forEach(([code, requests, error]) => {
      assert.equal(code, 64);
      assert.equal(requests, 0);
      assert.match(
        text(field(error, "message")),
        /The piped preview is for other input than this command names/u,
      );
    });
  });
});

void test("add --confirm-stdin refuses a preview that names fewer files than the command reads", async () => {
  await inDirectory(async (directory) => {
    await writeFile(join(directory, "a.md"), "alpha");
    await writeFile(join(directory, "b.md"), "beta");
    const output = withNode(script(), addPreview([entry("a.md", "alpha")]));
    assert.equal(
      await output.run([
        ...ADD_BASE,
        join(directory, "a.md"),
        join(directory, "b.md"),
        "--confirm-stdin",
      ]),
      64,
    );
    assert.deepEqual(output.requests, []);
  });
});

void test("add --yes sends no confirmation for a preview that names other files than the request", async () => {
  await inDirectory(async (directory) => {
    await writeFile(join(directory, "a.md"), "alpha");
    const output = withNode(
      script({
        files: [entry("a.md", "alpha")],
        previewed: [entry("a.md", "tampered")],
      }),
    );
    assert.equal(
      await output.run([
        ...ADD_BASE,
        join(directory, "a.md"),
        "--yes",
        ...FIXED,
      ]),
      69,
    );
    assert.deepEqual(output.methods(), [`${ADD}.preview`]);
  });
});

void test("an add whose commit outcome is unknown names its command ID to reconcile", async () => {
  await inDirectory(async (directory) => {
    await writeFile(join(directory, "a.md"), "alpha");
    const answer = answering(script({ files: [entry("a.md", "alpha")] }));
    const output = fixture((requests) => {
      const inner = scriptedTransport(answer, []);
      return {
        request: (envelope) => {
          requests.push(envelope.payload);
          return methodOf(envelope.payload) === `${ADD}.commit`
            ? Promise.reject(new MaiaClientError("outcome_unknown", "Lost."))
            : inner.request(envelope);
        },
      };
    });
    assert.equal(
      await output.run([
        ...ADD_BASE,
        join(directory, "a.md"),
        "--yes",
        ...FIXED,
      ]),
      76,
    );
    assert.deepEqual(record(JSON.parse(output.stderr.join(""))).recovery, {
      commandId,
    });
  });
});

void test("a removal whose confirmation outcome is unknown names its command ID to reconcile", async () => {
  const answer = answering(script());
  const output = fixture((requests) => {
    const inner = scriptedTransport(answer, []);
    return {
      request: (envelope) => {
        requests.push(envelope.payload);
        return methodOf(envelope.payload) === `${REMOVE}.confirm`
          ? Promise.reject(new MaiaClientError("outcome_unknown", "Lost."))
          : inner.request(envelope);
      },
    };
  });
  assert.equal(
    await output.run([...REMOVE_BASE, "old.md", "--yes", ...FIXED]),
    76,
  );
  assert.deepEqual(record(JSON.parse(output.stderr.join(""))).recovery, {
    commandId,
  });
});

void test("add at a terminal shows the files, asks, and sends nothing past the preview when the person declines", async () => {
  await inDirectory(async (directory) => {
    await writeFile(join(directory, "a.md"), "alpha");
    const files = [entry("a.md", "alpha")];
    const declined = withNode(script({ files }), {}, { answers: ["n"] });
    assert.equal(
      await declined.run([
        "project",
        "knowledge",
        "add",
        projectId,
        join(directory, "a.md"),
        ...FIXED,
      ]),
      1,
    );
    assert.deepEqual(declined.methods(), [`${ADD}.preview`]);
    assert.match(declined.stderr.join(""), /a\.md\t5\t/u);
    assert.match(declined.stderr.join(""), /Cancelled; nothing changed\./u);
    const accepted = withNode(script({ files }), {}, { answers: ["y"] });
    assert.equal(
      await accepted.run([
        "project",
        "knowledge",
        "add",
        projectId,
        join(directory, "a.md"),
        ...FIXED,
      ]),
      0,
    );
    assert.deepEqual(accepted.methods(), [
      `${ADD}.preview`,
      `${ADD}.confirm`,
      `${ADD}.chunk`,
      `${ADD}.commit`,
    ]);
  });
});

void test("rm --dry-run previews the paths a removal would delete", async () => {
  const output = withNode(script());
  assert.equal(
    await output.run([...REMOVE_BASE, "old.md", "--dry-run", ...FIXED]),
    0,
  );
  assert.deepEqual(output.requests, [
    {
      method: `${REMOVE}.preview`,
      parameters: {
        commandId,
        expectedRevision: "3",
        paths: ["old.md"],
        projectId,
      },
    },
  ]);
});

void test("rm --yes previews, then confirms with the digest the preview returned and prints the receipt", async () => {
  const output = withNode(script());
  assert.equal(
    await output.run([...REMOVE_BASE, "old.md", "--yes", ...FIXED]),
    0,
  );
  assert.deepEqual(output.methods(), [
    `${REMOVE}.preview`,
    `${REMOVE}.confirm`,
  ]);
  assert.deepEqual(requestOf(output, `${REMOVE}.confirm`), {
    commandId,
    expectedRevision: "3",
    inputDigest,
    paths: ["old.md"],
    projectId,
    proof,
    validUntil,
  });
  const printed = record(JSON.parse(output.stdout.join("")));
  assert.equal(field(printed.result, "command"), `${REMOVE}.confirm`);
  const plain = withNode(script());
  assert.equal(
    await plain.run([
      "project",
      "knowledge",
      "rm",
      projectId,
      "old.md",
      "--yes",
      ...FIXED,
    ]),
    0,
  );
  assert.equal(
    plain.stdout.join(""),
    `${projectId}\tremoved=1\trevision=4\tfiles=1\tbytes=3\treceipt_01\tnew\n`,
  );
});

void test("rm reads the set's revision first when none is given", async () => {
  const output = withNode(script());
  assert.equal(await output.run([...REMOVE_BASE, "old.md", "--dry-run"]), 0);
  assert.deepEqual(output.methods(), [
    "project.knowledge.list",
    `${REMOVE}.preview`,
  ]);
  assert.equal(requestOf(output, `${REMOVE}.preview`).expectedRevision, "3");
});

void test("rm --confirm-stdin confirms a piped preview of the same paths and refuses one of other paths or another Project", async () => {
  const preview = (paths: readonly string[], project = projectId) => ({
    actorId,
    commandId,
    expectedRevision: "3",
    fileCount: 1,
    inputDigest,
    method: `${REMOVE}.preview`,
    paths,
    projectId: project,
    proof,
    totalBytes: 3,
    validUntil,
  });
  const same = withNode(script(), preview(["old.md"]));
  assert.equal(
    await same.run([...REMOVE_BASE, "old.md", "--confirm-stdin"]),
    0,
  );
  assert.deepEqual(same.methods(), [`${REMOVE}.confirm`]);
  const refused = await Promise.all(
    [
      preview(["other.md"]),
      preview(["old.md", "other.md"]),
      preview(["old.md"], "project_02"),
    ].map(async (input) => {
      const output = withNode(script(), input);
      const code = await output.run([
        ...REMOVE_BASE,
        "old.md",
        "--confirm-stdin",
      ]);
      return [code, output.requests.length];
    }),
  );
  assert.deepEqual(refused, [
    [64, 0],
    [64, 0],
    [64, 0],
  ]);
  const fewer = withNode(script(), preview(["old.md"]));
  assert.equal(
    await fewer.run([...REMOVE_BASE, "old.md", "other.md", "--confirm-stdin"]),
    64,
  );
  assert.deepEqual(fewer.requests, []);
});
