import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { MaiaClientError } from "@maiaos/sdk";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { type CliIo, makeCli } from "../index.js";
import {
  NO_REMOTE_NODES,
  type ScriptedAnswer,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../testing/scripted-node.js";

const at = "2026-11-23T10:00:00.000Z";
const VALID_UNTIL = "2026-11-23T10:00:30.000Z";
const PROJECT = "project_01";
const DIGEST = `sha256:${"a".repeat(64)}`;
const INPUT_DIGEST = `sha256:${"b".repeat(64)}`;
const PROOF = "p".repeat(43);
const TEXT = "Run the tests before you finish.\nBe brief.\n";
const NEXT_TEXT = "Run the linter too.\n";
const NONE = Option.getOrNull(Option.none());
const GENERATED_ID = /^command_[0-9a-f]{32}$/u;

type Instructions = {
  readonly digest: string;
  readonly projectId: string;
  readonly revision: string;
  readonly text: string;
  readonly updatedAt: string;
};

const field = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, name)
    : undefined;
const textField = (value: unknown, name: string): string => {
  const found = field(value, name);
  return typeof found === "string" ? found : "";
};

const instructionsAt = (revision: string, text = TEXT): Instructions => ({
  digest: DIGEST,
  projectId: PROJECT,
  revision,
  text,
  updatedAt: at,
});

const receiptOf = (commandId: string, revision: string) => ({
  actorId: "actor_local_user",
  aggregateRevision: revision,
  commandId,
  createdAt: at,
  eventCursor: "3",
  method: "project.instructions.change.confirm",
  receiptId: "receipt_instructions1",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: PROJECT, type: "project-instructions" },
  updatedAt: at,
});

const failure = (code: string, message: string, retryable = false) =>
  ({ error: { code, message, retryable }, ok: false }) as const;

/**
 * A Node that keeps one Project's instructions as the protocol says: a change
 * needs the revision the record stands at, 0 before the first write, and each
 * one advances it by one.
 */
const instructionsNode = (start: Instructions | null) => {
  const state = { instructions: start };
  const revision = () => state.instructions?.revision ?? "0";
  const answer = (payload: unknown): ScriptedAnswer => {
    const parameters = field(payload, "parameters");
    const method = textField(payload, "method");
    const commandId = textField(parameters, "commandId");
    const expectedRevision = textField(parameters, "expectedRevision");
    const text = textField(parameters, "text");
    if (method === "project.instructions.show")
      return {
        ok: true,
        result: {
          instructions: state.instructions,
          method,
          projectId: PROJECT,
        },
      };
    if (expectedRevision !== revision())
      return failure(
        "storage_conflict",
        "The Project instructions changed since the expected revision.",
        true,
      );
    if (method === "project.instructions.change.preview")
      return {
        ok: true,
        result: {
          actorId: "actor_local_user",
          commandId,
          expectedRevision,
          inputDigest: INPUT_DIGEST,
          method,
          projectId: PROJECT,
          proof: PROOF,
          text,
          validUntil: VALID_UNTIL,
        },
      };
    const next = String(Number(expectedRevision) + 1);
    state.instructions = instructionsAt(next, text);
    return {
      ok: true,
      result: {
        actorId: "actor_local_user",
        commandId,
        delivery: "new",
        digest: DIGEST,
        expectedRevision,
        inputDigest: INPUT_DIGEST,
        method,
        projectId: PROJECT,
        receipt: receiptOf(commandId, next),
        revision: next,
      },
    };
  };
  return { answer, state };
};

const previewed = (commandId: string, text = TEXT, expectedRevision = "0") => ({
  actorId: "actor_local_user",
  commandId,
  expectedRevision,
  inputDigest: INPUT_DIGEST,
  method: "project.instructions.change.preview",
  projectId: PROJECT,
  proof: PROOF,
  text,
  validUntil: VALID_UNTIL,
});

type FixtureOptions = {
  readonly answer?: string;
  readonly interactive?: boolean;
  readonly piped?: unknown;
  readonly stdinIsTerminal?: boolean;
  readonly text?: string;
};

const fixture = (
  answer: (payload: unknown) => ScriptedAnswer,
  {
    answer: prompted,
    interactive,
    piped,
    stdinIsTerminal,
    text = TEXT,
  }: FixtureOptions = {},
) => {
  const requests: unknown[] = [];
  const stdinRequests: unknown[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    ...(interactive === true
      ? {
          interactive,
          prompt: () => Effect.succeed(prompted),
        }
      : {}),
    stderr: (chunk) => {
      stderr.push(chunk);
    },
    stdin: (request) => {
      stdinRequests.push(request);
      return Effect.succeed(
        request.label === "preview" ? JSON.stringify(piped) : text,
      );
    },
    ...(stdinIsTerminal === undefined ? {} : { stdinIsTerminal }),
    stdout: (chunk) => {
      stdout.push(chunk);
    },
  };
  const cli = makeCli(
    scriptedDependencies(
      scriptedConnector(
        scriptedConnection(scriptedTransport(answer, requests)),
      ),
      NO_REMOTE_NODES,
    ),
  );
  return {
    methods: () => requests.map((payload) => textField(payload, "method")),
    requests,
    run: (argv: readonly string[]) => Effect.runPromise(cli(argv, "0.0.0", io)),
    stderr: () => stderr.join(""),
    stdinRequests,
    stdout: () => stdout.join(""),
  };
};

const withFile = async (
  content: string | Uint8Array,
  use: (path: string) => Promise<void>,
): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), "maia-instructions-"));
  try {
    const path = join(directory, "instructions.md");
    await writeFile(path, content);
    await use(path);
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
};

const SET = ["project", "instructions", "set", "--project", PROJECT] as const;
const SHOW = ["project", "instructions", "show", "--project", PROJECT] as const;
const COMMAND = ["--command-id", "command_instr1"] as const;
const REVISED = ["--expected-revision", "0", ...COMMAND] as const;
const confirmation = (
  commandId: string,
  text = TEXT,
  expectedRevision = "0",
) => ({
  commandId,
  expectedRevision,
  inputDigest: INPUT_DIGEST,
  projectId: PROJECT,
  proof: PROOF,
  text,
  validUntil: VALID_UNTIL,
});

void test("show prints the lossless SDK result, and the text a person reads", async () => {
  const json = fixture(instructionsNode(instructionsAt("2")).answer);
  assert.equal(await json.run(["--json", ...SHOW]), 0);
  assert.deepEqual(json.requests, [
    { method: "project.instructions.show", parameters: { projectId: PROJECT } },
  ]);
  assert.deepEqual(JSON.parse(json.stdout()), {
    ok: true,
    result: {
      command: "project.instructions.show",
      result: {
        instructions: instructionsAt("2"),
        method: "project.instructions.show",
        projectId: PROJECT,
      },
    },
  });
  const text = fixture(instructionsNode(instructionsAt("2")).answer);
  assert.equal(await text.run(SHOW), 0);
  assert.equal(
    text.stdout(),
    `Revision: 2\nDigest:   ${DIGEST}\nUpdated:  ${at}\n\n${TEXT}`,
  );
});

void test("show says so for a Project that never had instructions, and for cleared ones", async () => {
  const never = fixture(instructionsNode(NONE).answer);
  assert.equal(await never.run(SHOW), 0);
  assert.equal(never.stdout(), "No instructions.\n");
  const cleared = fixture(instructionsNode(instructionsAt("3", "")).answer);
  assert.equal(await cleared.run(SHOW), 0);
  assert.match(cleared.stdout(), /^Revision: 3\n/u);
  assert.match(cleared.stdout(), /The instructions are cleared\.\n$/u);
});

void test("set --dry-run reads the revision, previews the text from standard input and confirms nothing", async () => {
  const output = fixture(instructionsNode(NONE).answer, {
    stdinIsTerminal: false,
  });
  assert.equal(await output.run(["--json", ...SET, "--dry-run"]), 0);
  const commandId = textField(
    field(output.requests[1], "parameters"),
    "commandId",
  );
  assert.match(commandId, GENERATED_ID);
  assert.deepEqual(output.requests, [
    { method: "project.instructions.show", parameters: { projectId: PROJECT } },
    {
      method: "project.instructions.change.preview",
      parameters: {
        commandId,
        expectedRevision: "0",
        projectId: PROJECT,
        text: TEXT,
      },
    },
  ]);
  assert.deepEqual(JSON.parse(output.stdout()), {
    ok: true,
    result: {
      command: "project.instructions.change.preview",
      result: previewed(commandId),
    },
  });
  assert.equal(output.stdinRequests.length, 1);
});

void test("set --expected-revision skips the read, and --file - names standard input", async () => {
  const node = instructionsNode(instructionsAt("4", TEXT));
  const output = fixture(node.answer);
  assert.equal(
    await output.run([
      ...SET,
      "--dry-run",
      "--file",
      "-",
      "--expected-revision",
      "4",
      ...COMMAND,
    ]),
    0,
  );
  assert.deepEqual(output.methods(), ["project.instructions.change.preview"]);
  assert.equal(
    output.stdout().split("\n")[0],
    [
      PROJECT,
      "expected revision 4",
      "command=command_instr1",
      `valid until ${VALID_UNTIL}`,
    ].join("\t"),
  );
  assert.equal(output.stdout().includes(PROOF), false);
});

void test("set reads the text from --file exactly as written, and generates a command id", async () => {
  await withFile(NEXT_TEXT, async (path) => {
    const output = fixture(instructionsNode(NONE).answer);
    assert.equal(await output.run([...SET, "--dry-run", "--file", path]), 0);
    const [, request] = output.requests;
    assert.equal(textField(field(request, "parameters"), "text"), NEXT_TEXT);
    assert.match(
      textField(field(request, "parameters"), "commandId"),
      GENERATED_ID,
    );
    assert.deepEqual(output.stdinRequests, []);
    assert.match(output.stdout(), /\nRun the linter too\.\n$/u);
  });
});

void test("set --yes previews, then confirms with exactly what the preview returned", async () => {
  const node = instructionsNode(NONE);
  const output = fixture(node.answer, { stdinIsTerminal: false });
  assert.equal(await output.run(["--json", ...SET, "--yes"]), 0);
  assert.deepEqual(output.methods(), [
    "project.instructions.show",
    "project.instructions.change.preview",
    "project.instructions.change.confirm",
  ]);
  const commandId = textField(
    field(output.requests[1], "parameters"),
    "commandId",
  );
  assert.match(commandId, GENERATED_ID);
  assert.deepEqual(output.requests[2], {
    method: "project.instructions.change.confirm",
    parameters: confirmation(commandId),
  });
  assert.equal(node.state.instructions?.revision, "1");
  assert.equal(
    field(field(JSON.parse(output.stdout()), "result"), "command"),
    "project.instructions.change.confirm",
  );
});

void test("set --yes prints one line with the revision, digest, receipt and delivery", async () => {
  const output = fixture(instructionsNode(NONE).answer, {
    stdinIsTerminal: false,
  });
  assert.equal(
    await output.run([...SET, "--yes", "--expected-revision", "0", ...COMMAND]),
    0,
  );
  assert.equal(
    output.stdout(),
    `${PROJECT}\trevision 1\t${DIGEST}\treceipt_instructions1\tnew\n`,
  );
});

void test("a person at a terminal sees the preview, and only a yes confirms", async () => {
  await withFile(TEXT, async (path) => {
    const yes = fixture(instructionsNode(NONE).answer, {
      answer: "y",
      interactive: true,
      stdinIsTerminal: true,
    });
    assert.equal(await yes.run([...SET, "--file", path, ...REVISED]), 0);
    assert.deepEqual(yes.methods().slice(-1), [
      "project.instructions.change.confirm",
    ]);
    assert.match(yes.stderr(), /Run the tests before you finish\./u);
    const no = fixture(instructionsNode(NONE).answer, {
      answer: "n",
      interactive: true,
      stdinIsTerminal: true,
    });
    assert.equal(await no.run([...SET, "--file", path, ...REVISED]), 1);
    assert.equal(
      no.methods().includes("project.instructions.change.confirm"),
      false,
    );
    assert.match(no.stderr(), /Cancelled; nothing changed\./u);
  });
});

void test("set --confirm-stdin sends exactly the piped confirmation and reads no text", async () => {
  const node = instructionsNode(NONE);
  const output = fixture(node.answer, {
    piped: previewed("command_instr1", NEXT_TEXT),
    stdinIsTerminal: false,
  });
  assert.equal(
    await output.run([
      "--json",
      "project",
      "instructions",
      "set",
      "--confirm-stdin",
    ]),
    0,
  );
  assert.deepEqual(output.requests, [
    {
      method: "project.instructions.change.confirm",
      parameters: confirmation("command_instr1", NEXT_TEXT),
    },
  ]);
  assert.deepEqual(
    output.stdinRequests.map((request) => field(request, "label")),
    ["preview"],
  );
  assert.equal(node.state.instructions?.text, NEXT_TEXT);
});

void test("set --confirm-stdin accepts the --json --dry-run envelope it is piped", async () => {
  const dryRun = fixture(instructionsNode(NONE).answer, {
    stdinIsTerminal: false,
  });
  assert.equal(
    await dryRun.run(["--json", ...SET, "--dry-run", ...REVISED]),
    0,
  );
  const confirm = fixture(instructionsNode(NONE).answer, {
    piped: JSON.parse(dryRun.stdout()),
    stdinIsTerminal: false,
  });
  assert.equal(
    await confirm.run([
      "--json",
      "project",
      "instructions",
      "set",
      "--confirm-stdin",
    ]),
    0,
  );
  assert.deepEqual(confirm.methods(), ["project.instructions.change.confirm"]);
});

void test("a stale revision is refused with the way to read the current one, and the text never reaches the record", async () => {
  const node = instructionsNode(instructionsAt("5"));
  const output = fixture(node.answer, { stdinIsTerminal: false });
  const code = await output.run([
    "--json",
    ...SET,
    "--yes",
    "--expected-revision",
    "4",
    ...COMMAND,
  ]);
  assert.equal(code, 75);
  assert.deepEqual(output.methods(), ["project.instructions.change.preview"]);
  const error = field(JSON.parse(output.stderr()), "error");
  assert.equal(field(error, "code"), "storage_conflict");
  assert.match(
    textField(error, "message"),
    /Run 'maia project instructions show --project project_01' for the current revision, then retry\.$/u,
  );
  assert.equal(node.state.instructions?.revision, "5");
});

void test("an unknown confirmation outcome names its command id to reconcile", async () => {
  const requests: unknown[] = [];
  const output = makeCli(
    scriptedDependencies(
      scriptedConnector(
        scriptedConnection({
          request: (envelope) => {
            requests.push(envelope.payload);
            return Promise.reject(
              new MaiaClientError("outcome_unknown", "Lost."),
            );
          },
        }),
      ),
      NO_REMOTE_NODES,
    ),
  );
  const stderr: string[] = [];
  const stdout: string[] = [];
  const io: CliIo = {
    stderr: (chunk) => {
      stderr.push(chunk);
    },
    stdin: () =>
      Effect.succeed(JSON.stringify(previewed("command_instr1", TEXT))),
    stdout: (chunk) => {
      stdout.push(chunk);
    },
  };
  const code = await Effect.runPromise(
    output(
      ["--json", "project", "instructions", "set", "--confirm-stdin"],
      "0.0.0",
      io,
    ),
  );
  assert.equal(code, 76);
  assert.deepEqual(stdout, []);
  assert.deepEqual(field(JSON.parse(stderr.join("")), "recovery"), {
    commandId: "command_instr1",
  });
});

void test("set refuses a bad command line before it reaches the Node", async () => {
  const refusals: readonly (readonly string[])[] = [
    ["project", "instructions", "set", "--dry-run"],
    ["project", "instructions", "set", "--yes"],
    [...SET],
    [...SET, "--dry-run", ...COMMAND],
    [...SET, "--dry-run", "--yes"],
    [...SET, "--dry-run", "--expected-revision", "-1"],
    [...SET, "--dry-run", "--expected-revision", "x"],
    [...SET, "--dry-run", "extra"],
    [...SET, "--dry-run", "--unknown", "1"],
    ["project", "instructions", "set", "--confirm-stdin", "--file", "x"],
    ["project", "instructions", "set", "--confirm-stdin", ...COMMAND],
    ["project", "instructions", "set", "--confirm-stdin", "extra"],
    ["project", "instructions", "show"],
    [...SHOW, "extra"],
  ];
  await Promise.all(
    refusals.map(async (argv) => {
      const output = fixture(instructionsNode(NONE).answer, {
        piped: previewed("command_instr1"),
        stdinIsTerminal: false,
      });
      assert.equal(await output.run(["--json", ...argv]), 64, argv.join(" "));
      assert.deepEqual(output.requests, [], argv.join(" "));
    }),
  );
});

void test("set never prompts for the text: a terminal and no --file is a usage error before any request", async () => {
  const output = fixture(instructionsNode(NONE).answer, {
    stdinIsTerminal: true,
  });
  assert.equal(await output.run([...SET, "--dry-run"]), 64);
  assert.deepEqual(output.requests, []);
  assert.deepEqual(output.stdinRequests, []);
  assert.match(output.stderr(), /Give the instructions with '--file <path>'/u);
});

void test("a --file that is missing, a directory or not UTF-8 is a usage error that names no path", async () => {
  const path = join(tmpdir(), "maia-instructions-absent", "instructions.md");
  const missing = fixture(instructionsNode(NONE).answer);
  assert.equal(await missing.run([...SET, "--dry-run", "--file", path]), 64);
  assert.equal(missing.stderr().includes(path), false);
  const directory = fixture(instructionsNode(NONE).answer);
  assert.equal(
    await directory.run([...SET, "--dry-run", "--file", tmpdir()]),
    64,
  );
  await withFile(new Uint8Array([255, 254, 253]), async (binary) => {
    const output = fixture(instructionsNode(NONE).answer);
    assert.equal(await output.run([...SET, "--dry-run", "--file", binary]), 64);
    assert.match(output.stderr(), /UTF-8/u);
  });
  assert.deepEqual([missing.requests, directory.requests], [[], []]);
});

void test("text over the 16 KiB cap is refused naming the cap, and never reaches the Node as a preview", async () => {
  const output = fixture(instructionsNode(NONE).answer, {
    stdinIsTerminal: false,
    text: "x".repeat(16_385),
  });
  assert.notEqual(await output.run([...SET, "--dry-run"]), 0);
  assert.match(output.stderr(), /at most 16384 UTF-8 bytes/u);
  assert.equal(
    output.methods().includes("project.instructions.change.preview"),
    false,
  );
});

void test("an empty text clears the instructions, and the preview says so", async () => {
  const node = instructionsNode(instructionsAt("2"));
  const output = fixture(node.answer, { stdinIsTerminal: false, text: "" });
  assert.equal(await output.run([...SET, "--dry-run"]), 0);
  assert.match(output.stdout(), /\nClears the instructions\.\n$/u);
  const confirmed = fixture(node.answer, { stdinIsTerminal: false, text: "" });
  assert.equal(await confirmed.run([...SET, "--yes"]), 0);
  assert.equal(node.state.instructions?.text, "");
  assert.equal(node.state.instructions?.revision, "3");
});
